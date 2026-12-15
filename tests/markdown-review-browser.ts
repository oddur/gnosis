import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitForWorkbenchQueue, waitSettled, screenshotsEnabled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow, ipcMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createMarkdownReviewService, type StoppedWorker } from '../src/markdown-review-service';
import type { MarkdownReviewRequest } from '../lib/markdown-review';

/**
 * Diagnostics for a Windows abort at exit, "PostQueuedCompletionStatus: (6) The handle is invalid" (libuv posting to an
 * event loop that is already closed). This suite is the only one that runs a Node worker thread in Electron's main
 * process. Logs the worker's thread id, exit code and stop time, the process's active resources when the suite
 * exits, and again at the process 'exit' event, so the next abort shows how far the exit got. Written synchronously:
 * the process ends right after, and a Windows pipe could drop a buffered line.
 */
function exitDiagnostics(stopped: StoppedWorker | undefined, stopping: number) {
  const exitCalled = performance.now();
  const note = (line: string) => fs.writeSync(2, `[markdown-review exit] ${line}\n`);
  const resources = () => process.getActiveResourcesInfo().join(', ') || 'none';
  note(
    (stopped
      ? `worker thread ${stopped.threadId} exited with code ${stopped.exitCode}`
      : 'no worker was running, or terminate failed') +
      ` ${Math.round(exitCalled - stopping)} ms after dispose; active resources: ${resources()}`
  );
  process.once('exit', (code) =>
    note(`process 'exit' (code ${code}) ${Math.round(performance.now() - exitCalled)} ms after app.exit; active resources: ${resources()}`)
  );
}
void app.whenReady().then(async () => {
  const service = createMarkdownReviewService(path.join(__dirname, 'markdown-review-worker.cjs'));
  let renders = 0;
  ipcMain.handle('fixture-markdown-review', (_event, request: MarkdownReviewRequest) => {
    renders++;
    return service.render(request);
  });
  const preload = path.join(__dirname, 'markdown-preload.cjs');
  fs.writeFileSync(
    preload,
    "const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('markdownFixture',r=>ipcRenderer.invoke('fixture-markdown-review',r));"
  );
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { preload, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_e, _l, message) => {
    if (message.includes('Error')) console.log(message);
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = async (code: string) => {
    for (let i = 0; i < 240; i++) {
      if (await js(code)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error('Timed out: ' + code + '\n' + (await js<string>('document.body.innerText.slice(-3500)')));
  };
  const click = (label: string) =>
    js(
      `(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.checkVisibility({visibilityProperty:true})&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!e)throw Error('Missing button '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  const target = 'section[aria-label="docs/retry.md"]';
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.focus();
    await js('document.fonts.ready');
    const dir = path.resolve('.impeccable/review/markdown-review');
    if (!screenshotsEnabled()) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  /** The stream has placed the file a jump brought into view, and every diff's jump has landed. */
  const landed = async () => {
    await waitSettled(win.webContents, 'diff-stream-hold');
    await waitSettled(win.webContents, 'diff-stream');
    await waitSettled(win.webContents, 'changes-jump');
  };
  /**
   * Resizes the window and waits until the page has the size the window got (a small screen may clamp it), has had a
   * resize event at it, and that resize has settled (lib/resize-activity.ts).
   */
  const resized = async (width: number, height: number) => {
    await js(`import('/lib/resize-activity.ts').then(()=>true)`);
    const before = win.getContentSize();
    win.setSize(width, height);
    for (let i = 0; ; i++) {
      const [w, h] = win.getContentSize();
      const moved = w !== before[0] || h !== before[1];
      const done = await js<boolean>(`import('/lib/resize-activity.ts').then(m=>{const r=m.lastResize();return innerWidth===${w}&&innerHeight===${h}&&(${!moved}||(!!r&&r.width===${w}&&r.height===${h}))&&!m.isResizing()})`);
      if (done) return;
      if (i >= 400) throw Error(`The page did not settle at ${w}×${h}`);
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  const within = (expression: string) =>
    js(`(()=>{const root=document.querySelector(${JSON.stringify(target)});${expression}})()`);
  const mode = (name: string) =>
    within(`[...root.querySelectorAll('.markdown-view-switch button')].find(b=>b.textContent==='${name}').click()`);
  try {
    await loadWorkbenchPage(win, (process.env.GNOSIS_WORKBENCH_URL ?? '') + '?markdown-review&keep-progress');
    await waitForWorkbenchQueue(win.webContents);
    await js(
      `window.fileReads=[];const read=window.electronAPI.getPrChangeFile;window.electronAPI.getPrChangeFile=r=>{window.fileReads.push(r);return read(r)};window.electronAPI.getReviewThreads=async()=>({headSha:'head-0',baseSha:'base-0',threads:[{id:'md-thread',path:'docs/retry.md',line:3,startLine:null,diffSide:'RIGHT',isResolved:false,isOutdated:false,viewerCanResolve:true,viewerCanUnresolve:false,comments:[{id:'md-comment',body:'Should cancellation also stop a pending retry?',createdAt:new Date().toISOString(),url:'https://github.com/klang/engine/pull/150#discussion_r1',author:{login:'maya',avatarUrl:''}}]}]});void 0`
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(win.webContents, 'openPr');
    await wait("!!document.querySelector('.pr-description')");
    await clickControl(win.webContents, 'changes');
    await wait(`!!document.querySelector('${target} .markdown-review')`);
    await js(
      `window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='retry.md').click();void 0`
    );
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='docs/retry.md'"
    );
    await waitSettled(win.webContents, 'diff-stream-hold');
    await waitSettled(win.webContents, 'diff-stream');
    await within("root.scrollIntoView({block:'start'})");
    await within(
      "const toggle=root.querySelector('.markdown-review-toolbar input'); if(!toggle.checked) toggle.click()"
    );
    await wait(`!!document.querySelector('${target} ins')`);
    assert.ok(
      await within("return root.querySelector('.markdown-block-content').textContent.includes('Retry failed requests')")
    );
    assert.ok(await within("return [...root.querySelectorAll('del')].some(n=>n.textContent==='three')"));
    assert.ok(await within("return [...root.querySelectorAll('ins')].some(n=>n.textContent==='five')"));
    // A heavily rewritten bullet shows the whole old item, then the whole new one, in the same list, each with its
    // inline code and a visible label; the lightly edited paragraph keeps the word view.
    const wholeItems = `const old=root.querySelector('li[data-md-whole=before]');const next=old?.parentElement.querySelector('li[data-md-whole=after]');return !!next&&!!(old.compareDocumentPosition(next)&Node.DOCUMENT_POSITION_FOLLOWING)&&!!old.querySelector('code')&&!!next.querySelector('code')&&!old.querySelector('del,ins')&&!next.querySelector('del,ins')&&old.querySelector('.md-whole-label').checkVisibility()&&next.querySelector('.md-whole-label').checkVisibility()`;
    assert.ok(await within(wholeItems), 'Rewritten bullet renders as an old block and a new block');
    assert.ok(
      await within("const del=[...root.querySelectorAll('p del')].find(n=>n.textContent==='three');return !!del&&!del.closest('[data-md-whole]')"),
      'Lightly edited paragraph stays word-level'
    );
    // The edit style choice overrides the threshold, both ways, and Automatic restores it.
    const editStyle = (value: string) =>
      within(`const s=root.querySelector('select[aria-label="Show edits as"]');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}))`);
    await editStyle('words');
    await wait(`!document.querySelector('${target} [data-md-whole]')&&[...document.querySelectorAll('${target} li')].some(li=>!!li.querySelector('del')&&li.textContent.includes('retry_exhausted')&&li.textContent.includes('dashboards'))`);
    await editStyle('blocks');
    await wait(`!!document.querySelector('${target} p[data-md-whole=before]')`);
    await editStyle('auto');
    await wait(`(()=>{const root=document.querySelector('${target}');${wholeItems}})()`);
    await wait("localStorage.getItem('gnosis-markdown-view:v1')?.includes('\"diffStyle\":\"auto\"')");
    assert.ok(await within("return root.querySelectorAll('.markdown-context-gap').length > 0"));
    assert.ok(
      await within("return !root.querySelector('.markdown-review-document').textContent.includes('Keep credentials')")
    );
    assert.ok(await within("return !root.querySelector('[id$=credentials]')"));
    await within("root.querySelector('a[href$=credentials]').click()");
    await wait("document.activeElement?.textContent === 'Credentials'");
    assert.ok(await within("return root.querySelector('.markdown-review-document').textContent.includes('Keep credentials')"));
    await within("root.querySelector('.markdown-context-gap').scrollIntoView({block:'center'})");
    await capture('folded');
    await within("root.querySelector('.markdown-context-gap button').click()");
    await wait(
      `document.querySelector('${target} .markdown-review-document')?.textContent.includes('Keep credentials')`
    );
    assert.ok(await within("return root.querySelector('.markdown-review-document').contains(document.activeElement)"));
    await capture('expanded');
    await within(
      "[...root.querySelectorAll('[data-md-block]')].find(b=>b.textContent.includes('Keep credentials')).querySelector('.markdown-source-link').click()"
    );
    await wait(`document.querySelector('${target} .changes-code')?.checkVisibility({visibilityProperty:true})`);
    await landed();
    await mode('Preview');
    await wait(
      `document.querySelector('${target} .markdown-review-document')?.textContent.includes('Keep credentials')`
    );
    await within("root.scrollIntoView({block:'start'})");
    await capture('desktop');
    await wait(
      `document.querySelector('${target} .markdown-review-discussion')?.textContent.includes('Should cancellation')`
    );
    await within(
      `const paragraph=[...root.querySelectorAll('.markdown-block-content p')].find(p=>p.textContent.includes('The client retries'));const range=document.createRange();range.selectNodeContents(paragraph);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);paragraph.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));`
    );
    await wait(`!!document.querySelector('${target} .markdown-selection-actions')`);
    await capture('selection');
    await within(
      "[...root.querySelectorAll('.markdown-selection-actions button')].find(b=>b.textContent.includes('Comment in source')).click()"
    );
    await wait(`document.querySelector('${target} .changes-code')?.checkVisibility({visibilityProperty:true})`);
    await landed();
    await wait(
      `(()=>{const root=document.querySelector('${target}');return [...root.querySelectorAll('diffs-container')].some(host=>host.getAttribute('aria-label')==='Source at new line 3' && document.activeElement===host)})()`
    );
    await mode('Preview');
    const fileReads = await js<number>('window.fileReads.length');
    await within("root.querySelector('.markdown-review-toolbar input').click()");
    assert.equal(await within("return root.querySelectorAll('.markdown-review del').length"), 0);
    assert.equal(await within("return root.querySelectorAll('.markdown-review table').length"), 1);
    await capture('clean');
    await mode('Source');
    await wait(`document.querySelector('${target} .changes-code')?.checkVisibility({visibilityProperty:true})`);
    await capture('source');
    await mode('Preview');
    await within("root.querySelector('.markdown-review-toolbar input').click()");
    assert.equal(await js('window.fileReads.length'), fileReads, 'Switching modes reuses full-file cache');
    await within(
      'root.querySelector(\'.markdown-review-navigation button[aria-label="Next Markdown change"]\').click()'
    );
    await wait(`document.querySelector('${target} .markdown-review-navigation span')?.textContent.startsWith('1 of')`);
    await js("document.documentElement.classList.add('dark')");
    await within("root.scrollIntoView({block:'start'})");
    await capture('dark');
    await within("root.querySelector('table').scrollIntoView({block:'center'})");
    await capture('table-code');
    await within("root.querySelector('.markdown-source-link').click()");
    await wait(
      `document.querySelector('${target} .markdown-view-switch button[aria-pressed=true]')?.textContent==='Source'`
    );
    await mode('Preview');
    win.setSize(900, 760);
    await within("root.scrollIntoView({block:'start'})");
    await capture('laptop');
    assert.ok(
      await within("const e=root.querySelector('.markdown-review');return e.scrollWidth<=e.clientWidth"),
      'Rendered prose stays within the file pane'
    );
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='new.md').click()");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='docs/new.md'"
    );
    await capture('added');
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='removed.md').click()");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='docs/removed.md'"
    );
    await capture('deleted');
    await clickControl(win.webContents, 'commits');
    await wait("[...document.querySelectorAll('.commit-stream-row .markdown-review')].some(e=>e.getClientRects().length)");
    await capture('commits');
    assert.ok(
      await js(
        "(()=>{const h=[...document.querySelectorAll('.commit-stream-row .changes-file-header h2')].find(e=>e.getClientRects().length);const r=h.getBoundingClientRect();return r.width>=40 && r.height>=16 && h.scrollWidth<=h.clientWidth+1 && h.textContent==='docs/new.md'})()"
      ),
      'Markdown commit header preserves file identity: the whole path shows, even beside the Markdown switch'
    );
    const first = "document.querySelector('.commit-stream-row .markdown-review')";
    await js(`${first}.querySelector('.markdown-review-toolbar input').click()`);
    await wait("localStorage.getItem('gnosis-markdown-view:v1')?.includes('false')");
    win.reload();
    // Workspace restoration keeps this PR open on Commits, including Markdown preferences.
    await wait("!!document.querySelector('.pr-summary-page .commit-stream-row')");
    await clickControl(win.webContents, 'changes');
    await wait("!!document.querySelector('.markdown-review')");
    assert.equal(
      await js("document.querySelector('.markdown-review-toolbar input').checked"),
      false,
      'Clean document choice survives reload'
    );
    await loadWorkbenchPage(win, (process.env.GNOSIS_WORKBENCH_URL ?? '') + '?markdown-explanation');
    win.setSize(1280, 900);
    await wait("document.querySelectorAll('.queue-item').length===7");
    await js(
      "window.electronAPI.getReviewThreads=async()=>({headSha:'head-1',baseSha:'base-1',threads:[{id:'explanation-thread',path:'docs/retry.md',line:22,startLine:null,diffSide:'RIGHT',isResolved:false,isOutdated:false,viewerCanResolve:true,viewerCanUnresolve:false,comments:[{id:'explanation-comment',body:'Does the limit include the first attempt?',createdAt:new Date().toISOString(),url:'https://github.com/klang/engine/pull/121#discussion_r1',author:{login:'maya',avatarUrl:''}}]}]});void 0"
    );
    await js("window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'review',reviewId:'workbench-review'}}))");
    await wait("!!document.querySelector('.pr-overview-tabs') || !!document.querySelector('.review-workspace')");
    await js("window.selectOption('[aria-label=\"Explanation section\"]', '1')");
    await wait("!!document.querySelector('.review-file-group .markdown-review ins')");
    assert.ok(
      await js("document.querySelector('.review-file-group').textContent.includes('four retries')"),
      'Inline insights appear with the rendered section'
    );
    assert.ok(await js("document.querySelector('.review-file-group').textContent.includes('Between saved sections')"));
    await wait(
      "document.querySelector('.review-file-group .markdown-review-discussion')?.textContent.includes('four retries')"
    );
    assert.ok(
      await js(
        "document.querySelector('.review-file-group .markdown-review').textContent.includes('Does the limit include')"
      ),
      'GitHub threads stay attached to rendered sections'
    );
    await capture('explanation-desktop');
    await js("document.querySelector('.inline-code-explanation').scrollIntoView({block:'center'})");
    await capture('explanation-context');
    await js(
      "(()=>{const word=document.querySelector('.review-file-group del');const range=document.createRange();range.selectNodeContents(word);window.getSelection().removeAllRanges();window.getSelection().addRange(range);word.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))})()"
    );
    await click('Comment in source');
    await wait('!!document.querySelector(\'diffs-container[aria-label="Source at old line 22"]\')');
    assert.ok(
      await js("document.activeElement?.getAttribute('aria-label')==='Source at old line 22'"),
      'Deleted text opens old source'
    );
    await capture('explanation-source');
    await click('Preview');
    await wait("!!document.querySelector('.review-file-group .markdown-review ins')");
    await js("document.querySelector('.review-file-group .markdown-review h1').closest('[data-md-block]').querySelector('.markdown-source-link').click()");
    await wait('!!document.querySelector(\'diffs-container[aria-label="Source at new line 10"]\')');
    // The jump has landed and the view that asked for it has cleared it ('review-source'): the destination must remain
    // expanded and focused after that update.
    await waitSettled(win.webContents, 'review-source');
    assert.ok(await js("[...document.querySelectorAll('.review-file-group diffs-container')].some(host => host.shadowRoot?.querySelector('[data-line-number=\"10\"]'))"));
    assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), 'Source at new line 10');
    await click('Preview');
    await wait("!!document.querySelector('.review-file-group .markdown-review ins')");
    await js("document.querySelector('.review-file-group .markdown-review-toolbar input').click()");
    await wait("document.querySelector('.review-file-group .markdown-review-mode')?.textContent==='Topic excerpts'");
    assert.ok(await js("!document.querySelector('.review-file-group del')"));
    await resized(900, 760);
    await js("document.documentElement.classList.add('dark')");
    assert.ok(await js("!!document.querySelector('.explanation-section-code .markdown-review')"), 'The preview stays in the reading document at laptop widths');
    assert.equal(await js('document.documentElement.scrollWidth > innerWidth'), false);
    await capture('explanation-laptop');
    await js("document.querySelector('.review-file-group .markdown-review h2').scrollIntoView({block:'center'})");
    await capture('explanation-laptop-content');
    await js("document.querySelector('.review-file-viewed input').click()");
    await wait("document.querySelector('.review-file-content')?.hidden === true");
    assert.ok(
      await js("!!document.querySelector('.explanation-viewed-code') && !!document.querySelector('.explanation-next-section')"),
      'Viewed collapse retains a clear status and persistent section navigation'
    );
    assert.ok(renders > 0, 'Comparison runs through the real backend worker');
    console.log(
      'Markdown review passed: actual worker, Changes/Commits, explanation previews, inline insights, GitHub threads, deleted-text source focus, cached toggles, Viewed and laptop layouts.'
    );
    // The worker thread must be stopped before the process ends (src/markdown-review-service.ts).
    const stopping = performance.now();
    exitDiagnostics(await service.dispose(), stopping);
    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    // The worker thread must be stopped before the process ends (src/markdown-review-service.ts).
    const stopping = performance.now();
    exitDiagnostics(await service.dispose(), stopping);
    win.destroy();
    app.exit(1);
  }
});

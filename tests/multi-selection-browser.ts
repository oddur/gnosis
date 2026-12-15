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
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw Error(`${code}: ${String(error)}`);
    }) as Promise<T>;
  const wait = (code: string) => waitFor(win.webContents, code);
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button,[role=menuitem]')].find(b=>b.checkVisibility()&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    // A menu item can appear a moment after the click that opens its menu.
    await wait(`!!${find}`);
    await js(
      `(()=>{const b=${find};if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  };
  /**
   * Opens the selection's actions menu and chooses `label`. A menu still closing from the previous action, or still
   * showing it, is waited out instead of toggled: the trigger is pressed only while no menu is open, until the item shows.
   */
  const chooseAction = async (label: string) => {
    const item = `[...document.querySelectorAll('[role=menuitem]')].some(b=>b.checkVisibility()&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}))`;
    await wait(
      `${item}||(()=>{const t=[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&b.getAttribute('aria-label')==='Selected entry actions');if(t&&t.getAttribute('aria-expanded')!=='true'&&!document.querySelector('[role=menu]')){t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));t.click()}return false})()`
    );
    await click(label);
  };
  /** After setSize, the page lays out at the window's new content width. */
  const resized = () => wait(`innerWidth===${win.getContentSize()[0]}`);
  const row = (name: string) =>
    `[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes(${JSON.stringify(name)}))`;
  const select = async (name: string, modifiers = {}) => {
    // Modified title clicks open tabs; row-body clicks retain additive selection.
    await js(`${row(name)}.closest('.queue-row-content').dispatchEvent(new MouseEvent('click',{bubbles:true,...${JSON.stringify(modifiers)}}))`);
  };
  /**
   * Records, from before the row is revealed until the menu shows, what could keep a right-click from opening it: the
   * tree's scrolling (Pierre ignores a right-click while `data-is-scrolling` is set, and closes an open menu on a later
   * scroll; Gnosis sends such a right-click again once the scroll ends, lib/tree-context-menu-replay.ts, so a second
   * `contextmenu` in the log is that replay), the menu and trigger state, focus, the row being replaced, and the diff's gap statuses. Windows CI once
   * timed out here with no menu (job 143876791214); `dump()` goes into that timeout's report.
   */
  const traceMenu = (expression: string) => `(()=>{
    window.__menuTrace?.stop();
    const t0=performance.now(),log=[],offs=[],at=()=>Math.round(performance.now()-t0);
    let gapNotes=0;
    const note=(kind,extra)=>{if(kind.startsWith('gap')&&++gapNotes>40)return;if(log.length<300)log.push({t:at(),kind,...extra})};
    const row=()=>${expression};
    const host=row()?.getRootNode()?.host,root=host?.shadowRoot;
    const trace={note,target:undefined,stop:()=>offs.forEach(off=>off())};
    const listen=(target,type,fn)=>{target.addEventListener(type,fn,true);offs.push(()=>target.removeEventListener(type,fn,true))};
    if(root){
      listen(root,'scroll',e=>note('scroll',{top:Math.round(e.target.scrollTop)}));
      listen(root,'contextmenu',e=>note('contextmenu',{path:e.composedPath().find(n=>n.dataset?.itemPath)?.dataset.itemPath}));
      const tree=new MutationObserver(records=>{for(const r of records){
        if(r.type==='attributes')note(r.attributeName,{on:r.target.dataset?.type||r.target.tagName,value:r.target.getAttribute(r.attributeName)});
        else for(const n of r.removedNodes)if(trace.target&&(n===trace.target||n.contains?.(trace.target)))note('target row removed')}});
      tree.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['data-is-scrolling','aria-expanded']});
      offs.push(()=>tree.disconnect());
    }
    const page=new MutationObserver(records=>{for(const r of records)for(const [nodes,kind] of [[r.addedNodes,'added'],[r.removedNodes,'removed']])for(const n of nodes){
      if(!(n instanceof Element))continue;
      if(n.matches('[role=menu]')||n.querySelector('[role=menu]'))note('menu '+kind);
      const gap=n.matches('.diff-gap-message,.diff-gap-loading')?n:n.querySelector('.diff-gap-message,.diff-gap-loading');
      if(gap)note('gap '+kind,{text:gap.textContent.slice(0,40)})}});
    page.observe(document.body,{subtree:true,childList:true});
    offs.push(()=>page.disconnect());
    listen(document,'focusin',()=>{const a=document.activeElement;note('focus',{on:a?.tagName,path:a?.shadowRoot?.activeElement?.dataset?.itemPath})});
    trace.dump=()=>{
      const b=row(),r=b?.getBoundingClientRect(),scroller=root?.querySelector('[data-file-tree-virtualized-scroll]');
      const tab=document.querySelector('.pr-changes-tab[data-state=active]');
      const gaps={};for(const g of document.querySelectorAll('.diff-gap-message,.diff-gap-loading')){const k=g.textContent.slice(0,40);gaps[k]=(gaps[k]??0)+1}
      return {
        target:{found:!!b,sameAsRightClicked:!!b&&b===trace.target,rightClickedStillConnected:trace.target?.isConnected,rect:r&&[r.x,r.y,r.width,r.height].map(Math.round),selected:b?.getAttribute('aria-selected')},
        treeHosts:document.querySelectorAll('file-tree-container').length,hostConnected:host?.isConnected,
        scroller:scroller&&{top:scroller.scrollTop,client:scroller.clientHeight,full:scroller.scrollHeight},
        scrolling:!!root?.querySelector('[data-is-scrolling]'),
        trigger:root?.querySelector('[data-type=context-menu-trigger]')?.getAttribute('aria-expanded'),
        rows:[...(root?.querySelectorAll('[role=treeitem]')??[])].map(e=>{const q=e.getBoundingClientRect();return e.dataset.itemPath+'@'+Math.round(q.y)+'+'+Math.round(q.height)+(e.getAttribute('aria-selected')==='true'?' selected':'')+(e.dataset.fileTreeStickyRow?' sticky':'')}),
        selection:document.querySelector('.file-tree-selection-status')?.textContent,
        filters:{toggles:[...(tab?.querySelectorAll('.changes-tree-toggles input')??[])].map(i=>i.parentElement.textContent.trim()+'='+i.checked),query:tab?.querySelector('.changes-tree-controls input')?.value,statuses:[...(tab?.querySelectorAll('aside [role=status]')??[])].map(s=>s.textContent.trim().slice(0,80))},
        gaps,log};
    };
    window.__menuTrace=trace;
  })()`;
  const context = async (expression: string) => {
    await js(traceMenu(expression));
    // The tree closes its menu while it scrolls, and focusing a clipped row scrolls it into view.
    // CI displays can be smaller than the window, so reveal the row and let scrolling settle first.
    await js(`${expression}.scrollIntoView({block:'nearest'})`);
    // The row is drawn and nothing is still scrolling, rather than a guess of two frames.
    await wait(
      `(()=>{const e=${expression};if(!e)return false;const r=e.getBoundingClientRect();return r.height>0&&!window.deepAll?.('[data-is-scrolling]').length})()`
    );
    await js(
      `(()=>{const b=${expression},t=window.__menuTrace;t.target=b;b.focus();const r=b.getBoundingClientRect();t.note('right-click',{path:b.dataset.itemPath,connected:b.isConnected,scrolling:!!b.closest('[data-is-scrolling]'),rect:[r.x,r.y,r.width,r.height].map(Math.round)});const sent=b.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,composed:true,button:2,clientX:r.x+25,clientY:r.y+10}));t.note('right-click handled',{prevented:!sent,scrolling:!!b.closest('[data-is-scrolling]')})})()`
    );
    await waitFor(win.webContents, "!!document.querySelector('[role=menu]')", { dump: 'window.__menuTrace?.dump()' });
    await js('window.__menuTrace.stop()');
  };
  const closeMenu = async () => {
    await js(
      "document.querySelector('[role=menu]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('[role=menu]')");
  };
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    const image = await captureStill(win);
    const dir = path.resolve('.impeccable/review/multi-selection');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name + '.png'), image.toPNG());
  };
  const url = `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&unread&file-filters`;
  try {
    await loadWorkbenchPage(win, url);
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await waitForWorkbenchQueue(win.webContents);
    await js(`(()=>{
      window.selectionCalls={stars:[],reads:[],mutes:[],explanations:[],briefings:[],refresh:[]};
      for (const [method,key] of [['workbenchStarPrs','stars'],['workbenchMarkPrRead','reads'],['workbenchMutePrs','mutes']]) {
        const original=window.electronAPI[method]; window.electronAPI[method]=async request=>{
          window.selectionCalls[key].push(request);
          if(key==='stars'&&window.failStar)throw Error('Saved stars unavailable');
          return original(request);
        };
      }
      window.electronAPI.startReview=async request=>{window.selectionCalls.explanations.push(request);return {reviewId:'selection-'+window.selectionCalls.explanations.length}};
      window.electronAPI.workbenchBriefing=async id=>{window.selectionCalls.briefings.push(id);return window.electronAPI.workbenchQueue()};
      const status=window.electronAPI.getPrStatus;window.electronAPI.getPrStatus=(url,force)=>{if(force)window.selectionCalls.refresh.push(url);return status(url,force)};
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedSelection=text}}});
    })()`);
    await select('Fix reconnect');
    await select('Introduce a bounded', { shiftKey: true });
    await wait("document.querySelector('.queue-selection-summary')?.textContent.includes('3 selected')");
    assert.equal(await js("document.querySelectorAll('.queue-row-main[aria-pressed=true]').length"), 3);
    await context(row('Reduce allocations'));
    assert.equal(await js("document.querySelector('.entry-menu-selection-title strong').textContent"), '3 entries selected');
    assert.equal(await js("document.querySelector('.entry-menu-selection-title > span').textContent"), '5 PRs');
    await capture('queue-light');
    await click('Copy PR links');
    await waitForValue(win.webContents, "window.copiedSelection?.split('\\n').length", 5);
    await chooseAction('Mark 1 PR as read');
    await wait('window.selectionCalls.reads.length===1');
    assert.equal(await js('window.selectionCalls.reads[0].receipts.length'), 1);
    await chooseAction('Star 5 PRs');
    await wait('window.selectionCalls.stars.length===1');
    assert.equal(await js('window.selectionCalls.stars[0].members.length'), 5);
    await wait("document.querySelectorAll('.queue-item.is-selected .entry-star-marker').length===3");
    await js('window.failStar=true');
    await chooseAction('Unstar 5 PRs');
    await wait("document.body.textContent.includes('Saved stars unavailable')");
    assert.equal(await js("document.querySelectorAll('.queue-row-main[aria-pressed=true]').length"), 3);
    await js('window.failStar=false');
    await chooseAction('Generate 3 explanations');
    await wait("!!document.querySelector('.explanation-setup-dialog .explanation-setup-footer')");
    assert.equal(await js('window.selectionCalls.explanations.length'), 0, 'Bulk generation waits for the file and style choices');
    await js("[...document.querySelectorAll('.explanation-setup-dialog button')].find(b=>b.textContent.trim()==='Generate 3 explanations').click()");
    await wait('window.selectionCalls.explanations.length===3');
    assert.equal(await js('new Set(window.selectionCalls.explanations.map(r=>r.subjectId)).size'), 3);
    await wait("!document.querySelector('.explanation-setup-dialog')");
    await chooseAction('Generate 3 briefings');
    await wait('window.selectionCalls.briefings.length===3');
    await wait("![...document.querySelectorAll('.entry-menu-item')].some(e=>e.textContent==='Generate 3 briefings')");
    await chooseAction('Refresh GitHub status');
    await wait('window.selectionCalls.refresh.length===5');
    // A different row gets its own menu, never the previous group's actions.
    await context(row('Add trace'));
    assert.ok(await js("!document.querySelector('[role=menu]').textContent.includes('entries selected')"));
    await closeMenu();
    await wait("!document.querySelector('.queue-selection-summary')");
    await select('Fix reconnect');
    await select('Reduce allocations', { metaKey: true });
    await wait("document.querySelector('.queue-selection-summary')?.textContent.includes('2 selected')");
    assert.equal(await js("document.querySelectorAll('.workspace-tab').length"), 1, 'Additive row selection does not open tabs');
    await select('Reduce allocations', { ctrlKey: true });
    await wait("!document.querySelector('.queue-selection-summary')");
    await js(
      `${row('Fix reconnect')}.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',shiftKey:true,bubbles:true}))`
    );
    await wait("document.querySelector('.queue-selection-summary')?.textContent.includes('2 selected')");
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'a',metaKey:true,bubbles:true}))");
    await wait("document.querySelector('.queue-selection-summary')?.textContent.includes('7 selected')");
    await js(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true}))"
    );
    await wait("document.querySelector('[role=menu]')?.textContent.includes('7 entries selected')");
    await js("document.documentElement.classList.add('dark')");
    win.setSize(900, 700);
    await resized();
    await capture('queue-dark-laptop');
    const ratio = await js<number>('devicePixelRatio');
    win.webContents.setZoomFactor(1.5);
    await wait(`Math.abs(devicePixelRatio-${ratio}*1.5)<0.01`);
    // The menu repositions for the zoomed viewport; it must end up inside it.
    await wait("(()=>{const r=document.querySelector('[role=menu]').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()");
    await capture('queue-dark-zoom');
    win.webContents.setZoomFactor(1);
    await wait(`devicePixelRatio===${ratio}`);
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    await closeMenu();
    await click('Clear entry selection');
    await select('Fix reconnect');
    await select('Reduce allocations', { metaKey: true });
    await js(
      `(()=>{const e=document.querySelector('[aria-label="Search PRs and stacks"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'reconnect');e.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await wait("!document.querySelector('.queue-selection-summary')");

    await js(
      `(()=>{const e=document.querySelector('[aria-label="Search PRs and stacks"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await wait("document.querySelectorAll('.queue-item').length===7");
    assert.ok(await js("!document.querySelector('.queue-selection-summary')"));
    await select('Fix reconnect');
    await select('Reduce allocations', { metaKey: true });
    await chooseAction('Mute 2 PRs');
    await wait('window.selectionCalls.mutes.length===1');
    assert.equal(await js('window.selectionCalls.mutes[0].members.length'), 2);

    await js(
      'window.electronAPI.workbenchMutePrs({muted:false,urls:window.selectionCalls.mutes[0].members.map(m=>m.url)}).then(()=>undefined)'
    );
    // The tree keeps its native selection, while modifier clicks leave the code's position alone.
    await loadWorkbenchPage(win, url);
    win.setSize(1280, 800);
    await resized();
    await wait("document.querySelectorAll('.queue-item').length===7");
    await js(
      // Kept PR tabs stay in the document while hidden; only search what is shown.
      "void (window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].flatMap(e=>e.shadowRoot?window.deepAll(selector,e.shadowRoot):[])].filter(e=>root!==document||e.checkVisibility()))"
    );
    await select('Fix reconnect');
    await clickControl(win.webContents, 'openPr');
    await clickControl(win.webContents, 'changes');
    await wait("!!document.querySelector('.pr-changes-tab[data-state=active] .changes-file-tree')");
    const treeRow = (key: string) =>
      `window.deepAll('[role=treeitem]').find(e=>e.dataset.itemPath===${JSON.stringify(key)})`;
    const treeClick = (key: string, modifiers = {}) =>
      js(
        `${treeRow(key)}.dispatchEvent(new MouseEvent('click',{bubbles:true,composed:true,...${JSON.stringify(modifiers)}}))`
      );
    await treeClick('src/other.ts');
    await wait("document.querySelector('[data-file][data-active=true]')?.dataset.file==='src/other.ts'");
    await treeClick('src/worker.ts', { shiftKey: true });
    await wait("document.querySelector('.file-tree-selection-status')?.textContent.includes('2 files selected')");
    assert.equal(await js("document.querySelector('[data-file][data-active=true]').dataset.file"), 'src/other.ts');
    await context(treeRow('src/worker.ts'));
    await wait("window.deepAll('[data-line]').length>0");
    await capture('files-light');
    await click('Mark selected files as viewed');
    await wait("document.querySelector('.pr-changes-tab[data-state=active] .changes-progress')?.textContent.includes('2 / 5')");
    // A selected directory plus its child never counts or saves the same file twice.
    await treeClick('tests/');
    await treeClick('src/other.ts', { metaKey: true });
    await context(treeRow('tests/'));
    assert.match(await js<string>("document.querySelector('[role=menu]').textContent"), /3 selected files/);
    await click('Mark selected files as viewed');
    await wait("document.querySelector('.pr-changes-tab[data-state=active] .changes-progress')?.textContent.includes('4 / 5')");
    // Outside the selection, a file context menu affects just that file.
    await context(treeRow('package-lock.json'));
    assert.ok(await js("document.querySelector('[role=menu]').textContent.includes('Mark file as viewed')"));
    await closeMenu();
    await treeClick('src/other.ts');
    await treeClick('src/worker.ts', { shiftKey: true });
    await js(
      `${treeRow('src/worker.ts')}.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,composed:true}))`
    );
    await wait("document.querySelector('[role=menu]')?.textContent.includes('Mark selected files as unviewed')");
    await js("document.documentElement.classList.add('dark')");
    win.setSize(900, 700);
    await resized();
    await capture('files-dark-laptop');

    await click('Mark selected files as unviewed');
    await wait("document.querySelector('.pr-changes-tab[data-state=active] .changes-progress')?.textContent.includes('2 / 5')");
    await js(
      `${treeRow('src/worker.ts')}.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,composed:true}))`
    );
    await wait('!document.querySelector(\'[aria-label="Clear file selection"]\')');
    await clickControl(win.webContents, 'commits');
    await wait("!!document.querySelector('.commit-row') && !!document.querySelector('.pr-changes-tab[data-state=active] .changes-file-tree')");
    await wait("document.querySelector('.pr-changes-tab[data-state=active] .changes-progress')?.textContent.includes('0 / 5')");
    await treeClick('src/other.ts');
    await treeClick('src/worker.ts', { shiftKey: true });
    await context(treeRow('src/worker.ts'));
    await click('Mark selected files as viewed');
    await wait("document.querySelector('.pr-changes-tab[data-state=active] .changes-progress')?.textContent.includes('2 / 5')");
    await clickControl(win.webContents, 'changes');
    await wait("document.querySelector('.pr-changes-tab[data-state=active] .changes-progress')?.textContent.includes('2 / 5')");
    console.log(
      'Multi-selection passed: queue ranges/toggles/keyboard, scoped menus, stack-preserving batches, failures, filters, file/folder selection, diff position, and commit progress.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    try {
      console.log(await js('document.body.innerText'));
    } catch {
      /* Window unavailable. */
    }
    app.exit(1);
  }
});

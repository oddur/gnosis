import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitForWorkbenchQueue, waitSettled } from './workbench-ready';
import { assertPerf, perfBudget } from './perf-budget';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => window.webContents.executeJavaScript(code) as Promise<T>;
  const wait = async (code: string) => {
    for (let i = 0; i < 160; i++) {
      if (await js(code)) return;
      // timing-ok: poll (the interval of a loop that re-checks a condition until it holds)
      await new Promise((r) => setTimeout(r, 25));
    }
    throw Error(`Timed out: ${code}`);
  };
  const click = async (label: string) =>
    js(
      `(()=>{const b=[...document.querySelectorAll('.commit-stream-row[data-active=true] button'),...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Missing button');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  /**
   * Every slowed read has answered and the diff stream has settled, so a late answer has had its chance to replace
   * what is shown. The reads stay slow (250 ms) so that later selections overtake them; nothing waits on that time.
   */
  const readsAnswered = async () => {
    await wait('window.readsDone===window.compareReads.length+window.fileReads.length');
    await waitSettled(window.webContents, 'diff-stream');
  };
  try {
    if (process.platform === 'darwin') app.show();
    window.show();
    window.focus();
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary`);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {width:1280,height:800,deviceScaleFactor:1,mobile:false});
    await window.webContents.debugger.sendCommand('Emulation.setCPUThrottlingRate', {rate:6});
    await waitForWorkbenchQueue(window.webContents);
    // Exercise the cache-hit path: background preparation may finish before spies attach.
    await js(`(async()=>{
      window.inspection=await import('/lib/inspection-cache.ts');
      await window.inspection.inspectionData.flush();
      const list=await window.electronAPI.getPrCommits('https://github.com/klang/engine/pull/150');
      window.adjacentSelection={url:list.url,prBaseSha:list.metadata.baseSha,prHeadSha:list.metadata.headSha,firstSha:'d'.repeat(40),lastSha:'d'.repeat(40)};
    })()`);
    await js(
      // timing-ok: latency (simulated read latency that no check waits on)
      `window.compareReads=[];window.fileReads=[];window.readsDone=0;const compare=window.electronAPI.getCommitComparison,file=window.electronAPI.getPrChangeFile;window.electronAPI.getCommitComparison=async(...args)=>{window.compareReads.push(args);try{await new Promise(r=>setTimeout(r,250));return await compare(...args)}finally{window.readsDone++}};window.electronAPI.getPrChangeFile=async(...args)=>{window.fileReads.push(args);try{await new Promise(r=>setTimeout(r,250));return await file(...args)}finally{window.readsDone++}};
      window.loadingShown=false;new MutationObserver(()=>{if(document.querySelector('.commit-stream-row[data-active=true] .changes-loading'))window.loadingShown=true}).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-active']});window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];void 0;`
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(window.webContents, 'openPr');
    await wait("!!document.querySelector('.pr-description')");
    await clickControl(window.webContents, 'commits');
    await wait("!!document.querySelector('.review-image-diff')");
    // Wait for automatic preparation, not a machine-dependent idle delay. A prepared commit needs no IPC: it shows without
    // reading its comparison again and without a loading phase, which is checked once it has settled. The time from the
    // click to its first frame, and whether the title was there by the second, are reported as perf.
    await wait(
      "window.inspection.comparisonIsReady(window.adjacentSelection, '')"
    );
    const clicked = await js<{ titleAtFrame: string; firstFrame: number }>(
      `(async()=>{window.loadingShown=false;window.switchReads=window.compareReads.length;const t=performance.now();
        window.emptyLoading=false;window.emptyWatch?.disconnect();window.emptyWatch=new MutationObserver(()=>{if(document.querySelector('.changes-empty')?.textContent.includes('Loading'))window.emptyLoading=true});window.emptyWatch.observe(document.body,{subtree:true,childList:true,characterData:true});
        document.querySelectorAll('.commit-row')[1].click();
        let firstFrame=0;
        // timing-ok: measure (the time to the click's first frame, reported through assertPerf)
        await new Promise(r=>requestAnimationFrame(()=>{firstFrame=performance.now()-t;requestAnimationFrame(r)}));
        return {titleAtFrame:document.querySelector('.commit-detail-title')?.textContent??'',firstFrame}})()`
    );
    assertPerf('diff navigation: prepared adjacent commit, click to first frame', clicked.firstFrame, perfBudget(100), {
      detail: `title by the second frame: ${JSON.stringify(clicked.titleAtFrame)}`,
    });
    // Once it shows and has settled, it must not have passed through a loading phase or read its comparison again.
    await wait("/retry boundaries/.test(document.querySelector('.commit-detail-title')?.textContent??'')");
    await waitSettled(window.webContents, 'diff-stream');
    const switched = await js<{ loading: boolean; title: string; reads: number }>(
      `(()=>{window.emptyWatch.disconnect();return {loading:window.loadingShown||window.emptyLoading,title:document.querySelector('.commit-detail-title')?.textContent??'',reads:window.compareReads.length-window.switchReads}})()`
    );
    console.log('Adjacent commit:', JSON.stringify(switched));
    assert.equal(
      switched.loading,
      false,
      'Selecting a prepared adjacent commit must not replace the diff with a loading phase'
    );
    assert.match(switched.title, /retry boundaries/);
    assert.equal(switched.reads, 0, 'Opening a prepared commit must not request its comparison again');
    await wait("!!document.querySelector('.review-image-diff')");
    await wait(`(() => {
      const selection = window.adjacentSelection;
      const snapshot = selection && window.inspection.peekComparison(selection);
      const file = snapshot?.files.find(f => f.path === 'src/new.ts');
      return !!file && window.inspection.fileIsReady(snapshot, file);
    })()`);
    await js("window.loadingShown=false;window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='new.ts').click()");
    // The prepared file is shown once its header is; it must not have passed through a loading phase on the way.
    await wait("document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/new.ts'");
    await waitSettled(window.webContents, 'diff-stream');
    const nextFile = await js<{ loading: boolean; path: string }>(
      `({loading:window.loadingShown||!!document.querySelector('.commit-stream-row[data-active=true] .changes-loading'),path:document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent??''})`
    );
    console.log('Unopened file:', JSON.stringify(nextFile));
    assert.equal(
      nextFile.loading,
      false,
      'The next file must be ready before selection, including files without a usable patch'
    );
    assert.equal(nextFile.path, 'src/new.ts');
    // A later file click must win over a slower response.
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='old.ts').click()");
    // Cold-file reachability is eventual; unlike the prepared-file assertion
    // above, it must allow deferred scroll restoration and file preparation.
    await wait("document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent === 'src/old.ts'");
    await window.webContents.debugger.sendCommand('Emulation.setCPUThrottlingRate', { rate: 1 });
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='worker.ts').click()");
    await wait("document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'");
    // The slower answer for old.ts has come back and been handled; worker.ts must still be the file shown.
    await readsAnswered();
    assert.equal(
      await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent"),
      'src/worker.ts',
      'A stale file response must not override the latest selection'
    );
    // Alternate merge parent is deliberately not speculatively loaded.
    await js("document.querySelectorAll('.commit-row')[0].click()");
    await wait('!!document.querySelector(\'[aria-label="Compare with parent"]\')');
    await js(
      `(()=>{window.parentReads=window.compareReads.length;const select=document.querySelector('[aria-label="Compare with parent"]');select.value='f'.repeat(40);select.dispatchEvent(new Event('change',{bubbles:true}));})()`
    );
    // The page has acted on the change once it asks for the other parent's comparison; the diff shown stays meanwhile.
    await wait('window.compareReads.length>window.parentReads');
    assert.equal(await js("!!document.querySelector('.commit-stream-row[data-active=true] .changes-loading')"), false);
    await js("document.querySelectorAll('.commit-row')[2].click()");
    await wait("/Introduce the queue/.test(document.querySelector('.commit-detail-title')?.textContent??'')");
    // The other parent's slower comparison has come back and been handled; the latest selection must still show.
    await readsAnswered();
    assert.match(
      await js<string>("document.querySelector('.commit-detail-title').textContent"),
      /Introduce the queue/,
      'The latest commit selection wins'
    );
    await clickControl(window.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-tree')");
    await js(`(()=>{const manifest=window.electronAPI.getPrChanges,read=window.electronAPI.getPrChangeFile;
      window.unsupportedReads=[];window.openedURLs=[];
      window.electronAPI.openExternal=async url=>window.openedURLs.push(url);
      window.electronAPI.getPrChanges=async(...args)=>{const s=await manifest(...args);return {...s,files:[...s.files,...['binary.dat','oversized.txt','invalid.txt','temporary.txt'].map(path=>({path:'unsupported/'+path,status:'added',additions:1,deletions:0,changeId:path}))]}};
      window.electronAPI.getPrChangeFile=async r=>{
        if(r.path.startsWith('unsupported/')){window.unsupportedReads.push(r.path);throw Error(r.path.endsWith('binary.dat')?'This binary file has no text preview. Open it on GitHub.':r.path.endsWith('oversized.txt')?'This file is too large to preview. Open it on GitHub.':r.path.endsWith('invalid.txt')?'This file is not UTF-8 text. Open it on GitHub.':'Network unavailable. Try again.')}
        return read(r);
      };
    })()`);
    await click('Update changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='binary.dat')");
    for (const name of ['binary.dat', 'oversized.txt', 'invalid.txt']) {
      await js(
        `window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${JSON.stringify(name)}).click()`
      );
      await wait(
        `document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='unsupported/${name}'`
      );
      await wait(
        "document.querySelector('.commit-stream-row[data-active=true] .changes-code-scroll [role=alert]')?.textContent.includes('Open it on GitHub')"
      );
      assert.equal(
        await js("!!document.querySelector('.commit-stream-row[data-active=true] .changes-loading')"),
        false
      );
      await click('Open on GitHub');
      assert.match(await js<string>('window.openedURLs.at(-1)'), /\/pull\/150\/files$/);
      await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-actions input').click()");
      assert.equal(
        await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-actions input').checked"),
        true,
        'Unsupported files can be marked Viewed'
      );
    }
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='worker.ts').click()");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'"
    );
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='temporary.txt').click()");
    await wait("document.querySelector('.pr-changes')?.textContent.includes('Network unavailable')");
    assert.equal(
      await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent"),
      'unsupported/temporary.txt',
      'A failed file stays reachable in the stream with its recovery actions'
    );
    console.log('Diff navigation performance checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

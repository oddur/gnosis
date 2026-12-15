import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitForWorkbenchQueue, waitSettled, screenshotsEnabled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  window.webContents.on('console-message', (_e, _l, m) => console.log('renderer:', m));
  const js = <T = unknown>(code: string) =>
    window.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code + ': ' + String(error));
    }) as Promise<T>;
  const wait = async (expression: string) => {
    for (let i = 0; i < 200; i++) {
      if (await js(expression)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    const state = await js(
      "({size:[innerWidth,innerHeight],active:document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file,rows:[...document.querySelectorAll('.commit-stream-row')].map(r=>r.dataset.file).slice(0,20),notice:document.querySelector('.changes-notice')?.textContent,focus:document.activeElement?.outerHTML.slice(0,200),settled:Object.fromEntries(['diff-stream','diff-stream-hold','diff-stream-anchor','pr-header'].map(k=>[k,window.__gnosisSettled?.settled(k)])),body:document.body.innerText.slice(0,1500)})"
    ).catch((error: unknown) => String(error));
    throw Error(`Timed out: ${expression}\n${JSON.stringify(state)}`);
  };
  /** Fonts loaded and no transition still running (an endless spinner does not count). */
  const painted = () =>
    wait(
      "document.fonts.status==='loaded'&&document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getComputedTiming().endTime===Infinity)"
    );
  /** The diff stream has put its anchored line back in place and drawn its rows at their measured heights. */
  const streamSettled = async () => {
    await waitSettled(window.webContents, 'diff-stream-anchor');
    await waitSettled(window.webContents, 'diff-stream-hold');
    await waitSettled(window.webContents, 'diff-stream');
  };
  // The stream is virtualized, so each rendered row is checked by its index in the tree's file order.
  const assertStreamFollowsTree = async () => {
    const order = await js<{ tree: string[]; rows: unknown[]; expected: unknown[] }>(`(()=>{
      const tree=window.deepAll('[role=treeitem]').map(e=>e.getAttribute('data-item-path')).filter(path=>path&&!path.endsWith('/'));
      const rows=[...document.querySelectorAll('.commit-stream-row')].map(row=>({index:Number(row.dataset.index),file:row.dataset.file}));
      return {tree,rows,expected:rows.map(row=>({index:row.index,file:tree[row.index]}))};
    })()`);
    assert.ok(order.rows.length > 0, 'The diff stream renders files');
    assert.deepEqual(order.rows, order.expected, `The diff stream follows the tree: ${order.tree.join(', ')}`);
  };
  // Native window bounds include platform chrome and may be clamped by CI displays.
  const viewport = async (width: number, height: number) => {
    await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await wait(`innerWidth===${width} && innerHeight===${height}`);
  };
  /** Clicks the button once it shows; what the click caused is waited for by the caller. */
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('.commit-stream-row[data-active=true] button'),...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.trim()===${JSON.stringify(label)} || b.getAttribute('aria-label')===${JSON.stringify(label)})`;
    await wait(`!!${find}`);
    await js(`(()=>{const b=${find};b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
  };
  const shots = path.resolve('.impeccable/review/changes');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    window.show();
    window.focus();
    await wait("document.visibilityState === 'visible'");
    await painted();
    if (!screenshotsEnabled()) return;
    fs.writeFileSync(path.join(shots, `${name}.png`), (await window.webContents.capturePage()).toPNG());
  };
  try {
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary`);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await viewport(1280, 800);
    window.webContents.setZoomFactor(1);
    await js("document.title='Gnosis — automated Changes checks'");
    await waitForWorkbenchQueue(window.webContents);
    await js("(async()=>{await (await import('/lib/inspection-cache.ts')).inspectionData.flush()})()");
    assert.deepEqual(
      await js(`(async()=>{
      const {prChangePreview,prPreviewSelection}=await import('/lib/pr-change-preview.ts');
      const file={path:'dir with spaces/name.ts',status:'modified',additions:1,deletions:1,changeId:'test',patch:'@@ -10,3 +10,3 @@\\n same\\n-old\\n+new\\n end'};
      const preview=prChangePreview(file);
      const added=prChangePreview({...file,status:'added',additions:2,deletions:0,patch:'@@ -0,0 +1,2 @@\\n+one\\n+two'});
      const deleted=prChangePreview({...file,status:'deleted',additions:0,deletions:2,patch:'@@ -1,2 +0,0 @@\\n-one\\n-two'});
      return {path:preview.name,selected:prPreviewSelection(preview,{side:'additions',start:11,end:11}),added:added.type,deleted:deleted.type,truncated:!prChangePreview({...file,additions:100}),svg:!prChangePreview({...file,path:'diagram.svg'})};
    })()`),
      {
        path: 'dir with spaces/name.ts',
        selected: '11: new',
        added: 'new',
        deleted: 'deleted',
        truncated: true,
        svg: true,
      }
    );
    await js(
      `window.fileReads=[];window.manifestReads=[];window.generationCalls=[];const read=window.electronAPI.getPrChangeFile;window.electronAPI.getPrChangeFile=async r=>{window.fileReads.push(r);/* timing-ok: latency */await new Promise(resolve=>setTimeout(resolve,200));return read(r)};const manifest=window.electronAPI.getPrChanges;window.electronAPI.getPrChanges=async(...args)=>{window.manifestReads.push(args);return manifest(...args)};window.electronAPI.startReview=async r=>window.generationCalls.push(r);void 0;`
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(window.webContents, 'openPr');
    await wait("!!document.querySelector('.pr-description')");
    assert.equal(await js('window.manifestReads.length'), 0);
    await js(
      `window.threadReads=0;window.electronAPI.getReviewThreads=async()=>(window.threadReads++,{headSha:'head-0',baseSha:'base-0',threads:[{id:'thread1',path:'src/worker.ts',line:36,startLine:null,diffSide:'RIGHT',isResolved:false,isOutdated:false,viewerCanResolve:true,viewerCanUnresolve:false,comments:[{id:'comment1',body:'Does this preserve the retry boundary?',createdAt:new Date().toISOString(),url:'https://github.com/o/r/pull/1#discussion_r1',author:{login:'maya',avatarUrl:''}}]}]});void 0;`
    );
    // The overview read the discussion before the mock was in place. Coming back to Summary revalidates it, so the
    // thread below comes from the mocked read, not from a later background refresh.
    await clickControl(window.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-tree')");
    await clickControl(window.webContents, 'conversation');
    await wait('window.threadReads>0');
    await clickControl(window.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-tree')");
    await wait("!!document.querySelector('.review-image-diff') || !!document.querySelector('.changes-code img')");
    // Search the actual shadow DOM, not an imitation of the tree.
    await js(
      `window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];window.openFile=name=>{const row=window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===name);if(!row)throw Error('Missing tree row '+name+' in '+window.deepAll('[role=treeitem]').map(e=>e.getAttribute('aria-label')).join('|')+' trees='+document.querySelectorAll('.changes-file-tree').length+' open='+[...document.querySelectorAll('.changes-workspace')].map(e=>e.className).join(','));row.click()};void 0;`
    );
    assert.deepEqual(
      await js(`(async()=>{
      const {inTreeOrder}=await import('/lib/tree-file-order.ts');
      const same=path=>path;
      return [
        inTreeOrder(['README.md','a.ts','src/b.ts','src/nested/c.ts','lib/d.ts'],same),
        inTreeOrder(['file10.ts','Z.ts','file2.ts','a.ts'],same),
        inTreeOrder(['02 · r #2/a.ts','01 · r #1/root.ts','02 · r #2/src/b.ts','01 · r #1/src/c.ts'],same),
      ];
    })()`),
      [
        ['lib/d.ts', 'src/nested/c.ts', 'src/b.ts', 'a.ts', 'README.md'],
        ['a.ts', 'file2.ts', 'file10.ts', 'Z.ts'],
        ['01 · r #1/src/c.ts', '01 · r #1/root.ts', '02 · r #2/src/b.ts', '02 · r #2/a.ts'],
      ],
      'Folders sort before files at every depth, with natural names'
    );
    await assertStreamFollowsTree();
    // A jump to the last file goes as far as the stream allows: its row at the top, or the stream at its end. A first
    // placement cut short while rows are still at their estimates is tried again as the stream grows, and the place
    // still holds once the jump's 1.5 s follow has ended.
    const lastFileInPlace = `(()=>{const s=document.querySelector('.commit-diff-stream');const r=document.querySelector('.commit-stream-row[data-file="pnpm-lock.yaml"]');
      if(!s||!r)return false;return Math.abs(r.getBoundingClientRect().top-s.getBoundingClientRect().top)<=1||Math.abs(s.scrollTop-(s.scrollHeight-s.clientHeight))<=1})()`;
    await js("window.openFile('pnpm-lock.yaml');window.lastJumpAt=performance.now()");
    await wait(lastFileInPlace);
    await wait(`performance.now()>window.lastJumpAt+1600 && ${lastFileInPlace}`);
    await js("window.openFile('worker.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'"
    );
    await wait("window.deepAll('[data-line]').length>0");
    assert.equal(await js('window.generationCalls.length'), 0);
    assert.equal(
      await js("window.fileReads.some(r=>r.path==='src/worker.ts')"),
      false,
      'Prepared files render without another full-file download'
    );
    assert.equal(await js('window.fileReads.length'), 0, 'Discovery prepared every file before inspection');
    assert.equal(
      await js("!!document.querySelector('.changes-loading')"),
      false,
      'A prepared text file renders immediately'
    );
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-code')?.textContent.includes('retry boundary')"
    );
    assert.equal(
      await js("!!document.querySelector('.commit-stream-row[data-active=true] .changes-code textarea')"),
      false,
      'Reply editors open on demand'
    );
    // d switches every diff between split and unified, saves the choice, and keeps the same line of the same file
    // at the top of the stream. Pierre's line index is shared by both layouts.
    const pressKey = (key: string, target = 'window') =>
      js<boolean>(
        `(()=>{const e=new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true,composed:true});${target}.dispatchEvent(e);return e.defaultPrevented})()`
      );
    await js(`window.streamTop=()=>{
      const stream=document.querySelector('.commit-diff-stream');const top=stream.getBoundingClientRect().top;
      const row=[...stream.querySelectorAll('.commit-stream-row:not([hidden])')].find(r=>{const b=r.getBoundingClientRect();return b.top<=top+1&&b.bottom>top+1});
      const lines=[...(row?.querySelector('diffs-container')?.shadowRoot?.querySelectorAll('[data-line-index]')??[])].map(e=>({e,r:e.getBoundingClientRect()})).filter(l=>l.r.height>0&&l.r.bottom>top);
      const line=lines.sort((a,b)=>a.r.top-b.r.top)[0];
      return {file:row?.dataset.file,line:line&&line.e.dataset.lineIndex.split(',')[0],offset:line&&Math.round(line.r.top-top),
        layout:document.querySelector('.pr-changes').dataset.diffLayout,active:document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file,
        split:!!row?.querySelector('diffs-container')?.shadowRoot?.querySelector('[data-code][data-deletions]')};
    };void 0`);
    await js(`(()=>{const stream=document.querySelector('.commit-diff-stream');const row=document.querySelector('.commit-stream-row[data-file="src/worker.ts"]');
      const line=[...row.querySelector('diffs-container').shadowRoot.querySelectorAll('[data-line-index]')].find(e=>e.getAttribute('data-line-type')==='change-addition');
      stream.scrollTop+=line.getBoundingClientRect().top-stream.getBoundingClientRect().top-6;})()`);
    await waitSettled(window.webContents, 'diff-stream');
    const beforeSwitch = await js<{ file: string; line: string; offset: number; layout: string; active: string }>(
      'window.streamTop()'
    );
    assert.equal(beforeSwitch.file, 'src/worker.ts');
    assert.equal(beforeSwitch.layout, 'unified');
    assert.equal(await pressKey('d', "document.querySelector('.commit-diff-stream')"), true);
    await wait("window.streamTop().layout==='split' && window.streamTop().split");
    await wait("window.electronAPI.loadPreferences().then(p=>p.diffLayout==='split')");
    // The stream keeps its line in place across the re-render; read where it came to rest.
    await streamSettled();
    const afterSwitch = await js<typeof beforeSwitch>('window.streamTop()');
    assert.equal(afterSwitch.file, beforeSwitch.file, 'The same file stays in view');
    assert.equal(afterSwitch.active, beforeSwitch.active);
    assert.equal(afterSwitch.line, beforeSwitch.line, `The same diff line stays at the top: ${JSON.stringify([beforeSwitch, afterSwitch])}`);
    assert.ok(
      Math.abs(afterSwitch.offset - beforeSwitch.offset) <= 2,
      `The line stays in place: ${JSON.stringify([beforeSwitch, afterSwitch])}`
    );
    // Never while typing: the file search keeps its letters and the layout does not change.
    const search = "document.querySelector('.changes-tree-controls input:not([type])')";
    assert.equal(await pressKey('d', search), false);
    assert.equal(await pressKey('u', search), false);
    assert.equal(await js("document.querySelector('.pr-changes').dataset.diffLayout"), 'split');
    await click('Diff appearance');
    await wait("document.querySelector('[aria-label=\"Diff layout\"]')?.value==='split'");
    assert.match(await js<string>("document.querySelector('.diff-layout-hint').textContent"), /Press d to switch/);
    await js(
      "document.querySelector('[aria-label=\"Diff appearance\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('[aria-label=\"Diff layout\"]')");
    await pressKey('u');
    await wait("window.streamTop().layout==='unified' && !window.streamTop().split");
    await wait("window.electronAPI.loadPreferences().then(p=>p.diffLayout==='unified')");
    await streamSettled();
    assert.equal(
      (await js<typeof beforeSwitch>('window.streamTop()')).line,
      beforeSwitch.line,
      'Switching back returns to the same line'
    );
    await js(
      `window.treeCount=path=>window.deepAll('[role=treeitem]').find(e=>e.getAttribute('data-item-path')===path)?.querySelector('[title*="GitHub"]')?.title;void 0;`
    );
    await wait("window.treeCount('src/worker.ts')?.includes('1 GitHub comment,')");
    assert.equal(await js("window.treeCount('src/new.ts')"), undefined);
    // All writes below use local mocks; never publish fixture feedback to GitHub.
    await js(`(async()=>{window.commentWrites=[];window.reviewWrites=[];window.failPost=false;window.discussion=await window.electronAPI.getReviewThreads();
      window.discussion.threads[0].comments[0].viewerCanUpdate=true;window.discussion.threads[0].comments[0].viewerCanDelete=true;
      const prior=structuredClone(window.discussion.threads[0]);
      prior.id='prior';prior.isResolved=true;prior.isOutdated=true;prior.comments[0].id='earlier-comment';
      prior.comments[0].body='Earlier discussion';window.discussion.threads.push(prior);
      window.electronAPI.getReviewThreads=async()=>structuredClone(window.discussion);
      window.electronAPI.reviewThreadAction=async r=>{window.commentWrites.push(r);const t=window.discussion.threads.find(t=>t.id===r.threadId);if(r.action==='reply')t.comments.push({...t.comments[0],id:'reply',body:r.body});else{t.isResolved=r.action==='resolve';t.viewerCanResolve=!t.isResolved;t.viewerCanUnresolve=t.isResolved}return structuredClone(t)};
      window.electronAPI.reviewCommentAction=async r=>{window.commentWrites.push(r);const t=window.discussion.threads.find(t=>t.id===r.threadId);t.comments=r.action==='edit'?t.comments.map(c=>c.id===r.commentId?{...c,body:r.body}:c):t.comments.filter(c=>c.id!==r.commentId);return structuredClone(t)};
      window.electronAPI.createReviewComment=async r=>{window.commentWrites.push(r);if(window.failPost)throw Error('Posting failed. Try again.');window.discussion.threads.push({...window.discussion.threads[0],id:'posted-'+window.commentWrites.length,line:r.line,diffSide:r.side,comments:[{...window.discussion.threads[0].comments[0],id:'posted-comment',body:r.body}]})};
      window.electronAPI.submitReview=async r=>{window.reviewWrites.push(r);return {reviewUrl:r.prUrl+'#review',droppedCommentCount:0}};
      window.fill=(selector,value)=>{const el=document.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
      window.commentFile='src/worker.ts';window.commentLine=()=>window.deepAll('[data-column-number]',[...document.querySelectorAll('.commit-stream-row')].find(e=>e.dataset.file===window.commentFile)).find(e=>e.getAttribute('data-column-number')==='36'&&e.getAttribute('data-line-type')==='change-addition').click();})()`);
    await click('Refresh comments');
    await wait("[...document.querySelectorAll('.github-thread button')].some(b=>b.textContent==='Edit')");
    await capture('stream-inline');
    await click('Threads');
    await wait("!!document.querySelector('.changes-threads .github-thread') && !document.querySelector('.commit-stream-file .github-thread')");
    await streamSettled();
    await wait("document.querySelectorAll('.thread-index button').length===2");
    await capture('stream-threads');
    await js("document.querySelector('.changes-threads [data-reply]').click()");
    await wait("!!document.querySelector('.changes-threads textarea')");
    await js("window.fill('.changes-threads textarea','Unsent reply for this thread')");
    await click('Next thread');
    await wait("document.querySelector('.changes-threads .github-thread[open]')?.dataset.threadId==='prior'");
    assert.equal(await js("!!document.querySelector('.changes-threads textarea')"), false);
    await js("document.querySelectorAll('.thread-filters [aria-pressed]')[1].click()");
    await wait("document.querySelectorAll('.thread-index button').length===1 && document.querySelector('.changes-threads textarea')?.value==='Unsent reply for this thread'");
    await js("document.querySelector('.changes-threads [data-dock-panel=chat]').click()");
    await wait("!!document.querySelector('.changes-chat [data-dock-panel=threads] .dock-draft') && !document.querySelector('.changes-threads')");
    await js("document.querySelector('.changes-chat [data-dock-panel=threads]').click()");
    await wait("document.querySelector('.changes-threads textarea')?.value==='Unsent reply for this thread' && document.querySelectorAll('.thread-index button').length===1");
    assert.equal(await js('window.commentWrites.length'), 0, 'Moving between threads and chat did not post the draft');
    await js("window.fill('.changes-threads textarea','')");
    await js("[...document.querySelectorAll('.changes-threads form button')].find(b=>b.textContent==='Cancel').click()");
    await wait("!document.querySelector('.changes-threads textarea')");
    await js("window.discussion.threads.pop();void 0");
    await click('Refresh comments');
    await wait("document.querySelector('.thread-filters button span')?.textContent==='1'");
    await js("document.documentElement.classList.add('dark')");
    await viewport(760, 740);
    await wait("getComputedStyle(document.querySelector('.changes-threads')).position==='absolute'");
    await streamSettled();
    await capture('threads-dark');
    await js("document.querySelector('.changes-threads .thread-location').click()");
    await wait("!!document.querySelector('.commit-stream-file .github-thread') && !document.querySelector('.changes-threads')");
    await streamSettled();
    await capture('inline-dark');
    await js("document.documentElement.classList.remove('dark')");
    await viewport(1280, 800);
    await click('Return to threads');
    await wait("!!document.querySelector('.changes-threads .github-thread')");
    await streamSettled();
    await js("document.querySelector('.changes-threads .thread-location').click()");
    await wait("document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file==='src/worker.ts'");
    await click('Close threads');
    await wait("!!document.querySelector('.commit-stream-file .github-thread') && !document.querySelector('.changes-threads')");
    await streamSettled();
    const fileToggle = `document.querySelector('.commit-stream-row[data-file="src/worker.ts"] .changes-file-fold')`;
    await js(`${fileToggle}.click()`);
    await wait(`${fileToggle}?.getAttribute('aria-expanded')==='false'`);
    assert.equal(await js(`${fileToggle}.closest('header').querySelector('input[type=checkbox]').checked`), false, 'Folding leaves viewed progress alone');
    await js(`${fileToggle}.click()`);
    await wait(`${fileToggle}?.getAttribute('aria-expanded')==='true' && !!document.querySelector('.commit-stream-file .github-thread')`);
    await streamSettled();
    // Viewed collapse and Unviewed-only filtering preserve the same live editor.
    const toggleWorkerViewed = () =>
      js(`document.querySelector('.commit-stream-row[data-file="src/worker.ts"] .changes-file-actions input').click()`);
    const toggleUnviewed = () => js("document.querySelector('.changes-tree-controls input[type=checkbox]').click()");
    await click('Edit');
    await js(
      "window.fill('.github-thread textarea','Unsaved edit survives Viewed.');window.editElement=document.querySelector('.github-thread textarea')"
    );
    await toggleWorkerViewed();
    await wait('window.editElement.isConnected && window.editElement.getClientRects().length===0');
    await toggleWorkerViewed();
    await wait('window.editElement.getClientRects().length>0');
    assert.equal(
      await js(
        "document.querySelector('.github-thread textarea')===window.editElement && window.editElement.value==='Unsaved edit survives Viewed.'"
      ),
      true
    );
    await toggleUnviewed();
    await toggleWorkerViewed();
    await wait(`document.querySelector('.commit-stream-row[data-file="src/worker.ts"]')?.hidden===true`);
    assert.equal(await js('window.editElement.isConnected'), true, 'Filtering keeps the edited row mounted');
    await toggleUnviewed();
    await toggleWorkerViewed();
    await wait('window.editElement.getClientRects().length>0');
    assert.equal(
      await js(
        "document.querySelector('.github-thread textarea')===window.editElement && window.editElement.value==='Unsaved edit survives Viewed.'"
      ),
      true
    );
    await click('Cancel');
    // A reply shows at once as sending. Collapsing and expanding the file during the write keeps it, never posts it
    // twice, and a failure afterwards still brings the text back with the error. This stands in for main: the write
    // waits, main pushes the discussion with the reply applied, then rolls it back when GitHub refuses.
    await js(`window.savedReplyAction=window.electronAPI.reviewThreadAction;window.pendingReplyCalls=0;
      window.electronAPI.reviewThreadAction=async r=>{window.pendingReplyCalls++;
        const shown=structuredClone(window.discussion);const t=shown.threads.find(t=>t.id===r.threadId);
        t.comments.push({...t.comments[0],id:'optimistic:reply',body:r.body,url:'',author:{login:'oddur',avatarUrl:''},sending:true,viewerCanUpdate:false,viewerCanDelete:false});
        window.fixtureOptimistic.emit(r.prUrl,shown);
        try{await new Promise((resolve,reject)=>window.rejectReply=()=>reject(Error('Reply failed; try again.')))}
        finally{window.fixtureOptimistic.emit(r.prUrl,structuredClone(window.discussion))}};void 0`);
    await click('Reply');
    await js("window.fill('.github-thread textarea','Pending reply survives Viewed.')");
    await click('Reply on GitHub');
    await wait('window.pendingReplyCalls===1');
    const sending = "[...document.querySelectorAll('.github-thread article[data-sending]')].some(a=>a.textContent.includes('Sending…')&&a.textContent.includes('Pending reply survives Viewed.'))";
    await wait(sending);
    assert.equal(await js("!!document.querySelector('.github-thread textarea')"), false, 'The composer closed: the reply shows as sending');
    await toggleWorkerViewed();
    await toggleWorkerViewed();
    await wait(`${sending} && document.querySelector('.github-thread article[data-sending]').getClientRects().length>0`);
    // A second reply cannot be sent while the first is sending, even after the thread remounted.
    await click('Reply');
    await js("window.fill('.github-thread textarea','Pending reply survives Viewed.')");
    assert.equal(await js("[...document.querySelectorAll('.github-thread button')].find(b=>b.textContent.trim()==='Reply on GitHub').disabled"), true);
    await js("document.querySelector('.github-thread form').requestSubmit()");
    assert.equal(await js('window.pendingReplyCalls'), 1, 'No duplicate submission');
    await click('Cancel');
    await js('window.rejectReply()');
    await wait("document.querySelector('.github-thread')?.textContent.includes('Reply failed; try again.')");
    await wait("document.querySelector('.github-thread textarea')?.value==='Pending reply survives Viewed.'");
    assert.equal(await js("!!document.querySelector('.github-thread article[data-sending]')"), false, 'The reply rolled back');
    await js('window.electronAPI.reviewThreadAction=window.savedReplyAction;void 0');
    await js("window.fill('.github-thread textarea','The retry stays inside the boundary.')");
    await click('Reply on GitHub');
    await wait("document.querySelector('.github-thread')?.textContent.includes('The retry stays')");
    await wait("window.treeCount('src/worker.ts')?.includes('2 GitHub comments')");
    await click('Resolve thread');
    await wait("document.querySelector('.github-thread-state')?.textContent.includes('Resolved')");
    await js("document.querySelector('.github-thread summary').click()");
    // The tree counts conversations still open on the current diff; Feedback keeps resolved ones.
    await wait("window.treeCount('src/worker.ts')===undefined");
    await click('Reopen thread');
    await wait("window.treeCount('src/worker.ts')?.includes('2 GitHub comments')");
    await click('Edit');
    await js("window.fill('.github-thread textarea','Updated review comment')");
    await click('Save changes');
    await wait("document.querySelector('.github-thread')?.textContent.includes('Updated review comment')");
    await click('Delete');
    await wait("document.querySelector('.github-thread')?.textContent.includes('Delete this comment from GitHub?')");
    await click('Delete comment');
    await wait("!document.querySelector('.github-thread')?.textContent.includes('Updated review comment')");
    await wait("window.treeCount('src/worker.ts')?.includes('1 GitHub comment,')");
    await js('window.commentLine()');
    await wait("!!document.querySelector('.changes-comment-composer textarea')");
    await js("window.fill('.changes-comment-composer textarea','Keep the cancellation boundary explicit.')");
    for (const width of [1280, 1024, 640, 1616]) {
      await viewport(width, width === 1616 ? 1200 : 800);
      if (width === 640) await js("document.querySelector('.changes-toolbar button').click()");
      await js(
        "document.querySelector('.changes-code-scroll').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));document.querySelector('.changes-comment-composer').scrollIntoView({block:'center'})"
      );
      await capture(`comments-composer-${width}`);
      if (width === 640) await js("document.querySelector('.changes-toolbar button').click()");
    }
    await viewport(1280, 800);
    await click('Add to review');
    await wait("!!document.querySelector('.changes-pending-comment')");
    assert.equal(
      await js('window.commentWrites.some(r=>r.body==="Keep the cancellation boundary explicit.")'),
      false,
      'Drafts stay private'
    );
    await clickControl(window.webContents, 'conversation');
    await clickControl(window.webContents, 'changes');
    await wait("!!document.querySelector('.changes-pending-comment')");
    await js("window.openFile('worker.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'"
    );
    await js('window.commentLine()');
    await wait("!!document.querySelector('.changes-comment-composer textarea')");
    await js("window.failPost=true;window.fill('.changes-comment-composer textarea','An immediate comment.')");
    await click('Post to GitHub now');
    await wait("document.querySelector('.changes-comment-composer')?.textContent.includes('Posting failed')");
    assert.equal(
      await js("document.querySelector('.changes-comment-composer textarea').value"),
      'An immediate comment.'
    );
    await js('window.failPost=false');
    await click('Post to GitHub now');
    await wait("!document.querySelector('.changes-comment-composer')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-code')?.textContent.includes('An immediate comment.')"
    );
    await wait("window.treeCount('src/worker.ts')?.includes('2 GitHub comments')");
    await click('Review PR #150 (1)');
    await wait("document.querySelector('[role=dialog]')?.textContent.includes('Keep the cancellation boundary')");
    await capture('comments-submit');
    await click('Submit review');
    await wait("document.querySelector('[role=dialog]')?.textContent.includes('Feedback submitted')");
    assert.equal(await js('window.reviewWrites[0].prUrl'), 'https://github.com/klang/engine/pull/150');
    assert.equal(await js('window.reviewWrites[0].comments.length'), 1);
    await click('Done');
    await wait("!document.querySelector('.changes-pending-comment')");
    const lineCount = await js<number>("window.deepAll('[data-line]').length");
    // A gap reveals lines from the after side (#299).
    await js("document.querySelector('.commit-stream-row[data-active=true] .diff-gap[data-gap] button').click()");
    await wait(`window.deepAll('[data-line]').length>${lineCount}`);
    await capture('desktop');
    await js(
      "window.openFile('worker.ts');window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='worker.ts').focus()"
    );
    window.focus();
    // The page counts the key as handled once its keyup arrives (its keydown ran first), instead of a 100 ms sleep.
    await js("window.__upKeys=0;window.__upKeyCount??=(addEventListener('keyup',e=>{if(e.key==='ArrowUp')window.__upKeys++},true),true);void 0");
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Up' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Up' });
    await wait('window.__upKeys===1');
    // The key was handled; read once the stream has placed the opened file and drawn its rows.
    await streamSettled();
    assert.equal(
      await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2').textContent"),
      'src/worker.ts',
      'Arrows do not activate files'
    );
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/old.ts'"
    );
    await js("window.openFile('worker.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'"
    );
    assert.equal(
      await js("!!document.querySelector('.changes-loading')"),
      false,
      'Returning to an opened file must not show Loading file contents'
    );
    await click('Viewed & next');
    await wait("document.querySelector('.changes-progress')?.textContent.includes('1 / 5')");
    await js("window.openFile('new.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/new.ts'"
    );
    await wait("window.deepAll('[data-line]').length>0");
    await js("window.openFile('worker.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'"
    );
    await js("window.openFile('new.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/new.ts'"
    );
    assert.equal(
      await js("!!document.querySelector('.changes-loading')"),
      false,
      'Files without patches also reopen synchronously from the renderer cache'
    );
    await click('Ask about this');
    // The composer loads with the chat (components/chat-lazy.tsx).
    await wait("!!document.querySelector('#changes-question')");
    await js(
      `(()=>{const input=document.querySelector('#changes-question');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'What changes here?');input.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await js("document.querySelector('.changes-chat form').requestSubmit()");
    await wait("document.querySelector('.changes-chat .chat-conversation')?.textContent.includes('retry boundary')");
    await capture('chat');
    await click('Close chat');
    await clickControl(window.webContents, 'conversation');
    await clickControl(window.webContents, 'changes');
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/new.ts'"
    );
    await click('Ask about this');
    await wait("document.querySelector('.changes-chat .chat-conversation')?.textContent.includes('retry boundary')");
    await click('Close chat');
    await js("window.openFile('worker.ts')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-file-header h2')?.textContent==='src/worker.ts'"
    );
    assert.equal(
      await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-actions input').checked"),
      true,
      'Viewed survives tab switches'
    );
    await js("document.documentElement.classList.add('dark')");
    await viewport(1024, 768);
    await capture('user-1024');
    await viewport(640, 740);
    await capture('mobile-tree');
    await js("document.querySelector('.changes-toolbar button').click()");
    await capture('mobile');
    await viewport(1280, 800);
    await js(
      "window.prChangeChecks=0;window.electronAPI.checkPrChanges=async()=>{window.prChangeChecks++;return {baseSha:'base-0',headSha:'new-head'}};void 0"
    );
    window.show();
    window.focus();
    await wait("document.visibilityState==='visible'");
    await clickControl(window.webContents, 'conversation');
    await wait("!document.querySelector('.pr-changes')?.checkVisibility()");
    await clickControl(window.webContents, 'changes');
    // The check has answered, its answer is shown, and the stream has come to rest on what it shows.
    await wait("window.prChangeChecks>0 && !!document.querySelector('.changes-notice')?.textContent.includes('New commits')");
    await waitSettled(window.webContents, 'diff-stream');
    // A single PR's files carry no commit chip any more (only a stack's combined view names PRs and commits): the
    // revision stays the shown one while the update waits to be asked for.
    assert.equal(
      await js("document.querySelector('.changes-notice')?.textContent.includes('New commits') ?? false"),
      true,
      'The new commits wait to be asked for'
    );
    assert.equal(
      await js("window.manifestReads.some(r=>r[2]?.revision?.headSha==='new-head')"),
      false,
      'New commits never replace the displayed revision automatically'
    );
    await click('Update changes');
    await wait('window.manifestReads.some(r=>r[1]===true)');
    await click('Next change');
    await wait(
      "!!document.querySelector('.pr-summary-page.showing-changes') && document.querySelector('.pr-overview-heading h1')?.textContent.includes('Reduce allocations')"
    );
    await clickControl(window.webContents, 'queue');
    await js(
      `window.threadReads=[];window.electronAPI.getReviewThreads=async url=>{window.threadReads.push(url);const count=Number(url.split('/').pop())-119;return {headSha:'head-'+(count-1),baseSha:'base-'+(count-1),threads:[{...window.discussion.threads[0],comments:Array.from({length:count},(_,i)=>({...window.discussion.threads[0].comments[0],id:'comment-'+i}))}]}};void 0;`
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await clickControl(window.webContents, 'openStack');
    await clickControl(window.webContents, 'changes');
    await wait("document.querySelector('.changes-progress')?.textContent.includes('/ 15')");
    await assertStreamFollowsTree();
    await js(
      "window.deepAll('[role=treeitem]').find(e=>e.getAttribute('data-item-path')?.includes('#121/src/worker.ts')).click()"
    );
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file.includes('#121')"
    );
    assert.equal(
      await js("document.querySelector('.commit-stream-row[data-active=true] .changes-file-actions input').checked"),
      false,
      'Same paths in different PRs have separate progress'
    );
    await wait('window.threadReads.length===3');
    await js(
      `(()=>{const input=document.querySelector('[aria-label="Find changed files"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'worker.ts');input.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await wait("window.deepAll('[data-item-type=file]').length===3");
    for (const [pr, count] of [
      [120, 1],
      [121, 2],
      [122, 3],
    ]) {
      assert.equal(
        await js(
          `window.deepAll('[role=treeitem]').find(e=>e.getAttribute('data-item-path')?.includes('#${pr}/src/worker.ts'))?.querySelector('[title*="GitHub"]')?.title.includes('${count} GitHub comment')`
        ),
        true
      );
    }
    await capture('stack');
    await js(
      `(()=>{const input=document.querySelector('[aria-label="Find changed files"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'worker.ts');input.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await wait("window.deepAll('[data-item-type=file]').length===3");
    assert.equal(await js('window.generationCalls.length'), 0);
    await js(
      "window.commentFile=window.deepAll('[role=treeitem]').find(e=>e.getAttribute('data-item-path')?.includes('#121/src/worker.ts')).getAttribute('data-item-path')"
    );
    await js('window.commentLine()');
    await wait("!!document.querySelector('.changes-comment-composer textarea')");
    await js("window.fill('.changes-comment-composer textarea','Only for the middle PR.')");
    await click('Add to review');
    await click('Review PR #121 (1)');
    await wait("!!document.querySelector('[role=dialog]')");
    await click('Submit review');
    await wait("document.querySelector('[role=dialog]')?.textContent.includes('Feedback submitted')");
    assert.equal(await js('window.reviewWrites.at(-1).prUrl'), 'https://github.com/klang/engine/pull/121');
    assert.equal(await js('window.reviewWrites.at(-1).comments[0].path'), 'src/worker.ts');
    await click('Done');
    await js('window.commentLine()');
    await wait("!!document.querySelector('.changes-comment-composer textarea')");
    await js("window.fill('.changes-comment-composer textarea','Persist this draft across restarts.')");
    await click('Add to review');
    await wait("!!document.querySelector('.changes-pending-comment')");
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&keep-progress`);
    // The restored workspace reopens Changes with the same file and review drafts.
    await wait("!!document.querySelector('.pr-summary-page .changes-file-tree')");
    await wait(
      "document.querySelector('.commit-stream-row[data-active=true] .changes-code')?.textContent.includes('Persist this draft across restarts.')"
    );
    await js(
      `const read=window.electronAPI.getPrChanges;window.electronAPI.getPrChanges=async (...args)=>{const value=await read(...args);return {...value,metadata:{...value.metadata,headSha:'new-head'}}};void 0;`
    );
    await click('Update changes');
    await wait("[...document.querySelectorAll('.changes-notice')].some(e=>e.textContent.includes('earlier version'))");
    assert.equal(
      await js("[...document.querySelectorAll('button')].filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.includes('Review PR #121')).disabled"),
      true
    );
    await click('Show drafts');
    await wait(
      "document.querySelector('.changes-drafts')?.textContent.includes('Persist this draft across restarts.')"
    );
    await capture('comments-stale-drafts');
    await click('Remove draft');
    await wait("![...document.querySelectorAll('button')].filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.includes('Review PR #121')).disabled");
    // Cold Changes inventories restore a distant file and keep mounts bounded.
    await js(String.raw`(async()=>{
      window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];
      const {mountLargeComparison}=await import('/tests/fixtures/commit-stream.tsx');
      const queue=await window.electronAPI.workbenchQueue();
      const member={...queue.items[0].subject.members[0],url:'https://github.com/klang/engine/pull/999'};
      const subject={...queue.items[0].subject,id:'large-changes-stream-test',kind:'pr',members:[member],edges:[]};
      const original=await window.electronAPI.getPrChanges(member.url);
      const snapshot={...original,url:member.url,metadata:{...original.metadata,state:'open',merged:false,headSha:'large-changes-head'},files:Array.from({length:120},(_,i)=>({path:'src/file'+String(i).padStart(3,'0')+'.ts',status:'modified',additions:1,deletions:1,changeId:'large-changes-'+i,patch:'@@ -1 +1 @@\n-old\n+new'}))};
      const read=window.electronAPI.getPrChanges;
      window.electronAPI.getPrChanges=async(url,...args)=>url===member.url ? (/* timing-ok: latency */await new Promise(r=>setTimeout(r,100)),snapshot) : read(url,...args);
      window.electronAPI.checkPrChanges=async()=>snapshot.metadata;
      window.largeReads=[];window.electronAPI.getPrChangeFile=async r=>{window.largeReads.push(r);throw Error('Unexpected full-content read')};
      window.electronAPI.createReviewComment=async r=>{window.pendingComment=r;await new Promise((resolve,reject)=>window.rejectComment=()=>reject(Error('Offline: retry your comment.')))};
      mountLargeComparison(subject,snapshot,{...await window.electronAPI.loadPreferences(),diffLayout:'unified',diffAppearance:{contextLines:3}},true);
    })()`);
    await wait(
      "document.querySelector('#large-stream-test .commit-stream-row[data-active=true]')?.dataset.file==='src/file119.ts'"
    );
    // The rows are counted once the stream has settled, not mid-measure. The active file's lines are drawn from its
    // patch: by then any full-content read it would make has started (a negative check).
    await waitSettled(window.webContents, 'diff-stream');
    await wait(
      "window.deepAll('[data-line]',document.querySelector('#large-stream-test .commit-stream-row[data-active=true]')).length>0"
    );
    assert.ok((await js<number>("document.querySelectorAll('#large-stream-test .commit-stream-row').length")) < 15);
    assert.deepEqual(await js('window.largeReads'), []);
    await js(
      `(()=>{const root=document.querySelector('#large-stream-test .commit-stream-row[data-active=true]');window.deepAll('[data-column-number]',root).find(e=>e.getAttribute('data-column-number')==='1'&&e.getAttribute('data-line-type')==='change-addition').click()})()`
    );
    await wait("!!document.querySelector('#large-stream-test .changes-comment-composer textarea')");
    await js(
      `(()=>{const el=document.querySelector('#large-stream-test textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Keep this pending comment.');el.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await js(
      "[...document.querySelectorAll('#large-stream-test button')].find(b=>b.textContent==='Post to GitHub now').click()"
    );
    await wait('!!window.rejectComment');
    // The comment is posting: main shows it as a sending thread, so the composer closes at once.
    await wait("!document.querySelector('#large-stream-test .changes-comment-composer')");
    await js(
      `(()=>{const el=document.querySelector('#large-stream-test .commit-diff-stream');el.dispatchEvent(new WheelEvent('wheel',{deltaY:-10000,bubbles:true}));el.scrollTop=0;el.focus()})()`
    );
    await wait(
      "document.querySelector('#large-stream-test .commit-stream-row[data-active=true]')?.dataset.file==='src/file000.ts'"
    );
    assert.equal(await js('window.pendingComment.path'), 'src/file119.ts');
    // GitHub refuses while the file is out of view: the failure still reaches the reader, with Retry.
    await js('window.rejectComment()');
    await wait("[...document.querySelectorAll('[class*=toast], li, [role=dialog], [role=alertdialog], [role=alert], [role=status]')].some(e=>e.textContent.includes('Comment wasn’t posted')&&e.textContent.includes('Offline: retry your comment.'))");
    // Back on the file, the composer is open again with the text and the error. The failed comment brings its file's
    // row into the tree; that can land a moment after the toast.
    await wait("window.deepAll('[role=treeitem]',document.querySelector('#large-stream-test')).some(e=>e.getAttribute('data-item-path')==='src/file119.ts')");
    await js(
      `(()=>{const root=document.querySelector('#large-stream-test');const row=window.deepAll('[role=treeitem]',root).find(e=>e.getAttribute('data-item-path')==='src/file119.ts');if(!row)throw Error('Missing tree row src/file119.ts');row.click()})()`
    );
    await wait(
      "document.querySelector('#large-stream-test .commit-stream-row[data-active=true]')?.dataset.file==='src/file119.ts'"
    );
    await wait("document.querySelector('#large-stream-test .changes-comment-composer textarea')?.value==='Keep this pending comment.'");
    await wait(
      "document.querySelector('#large-stream-test .changes-comment-composer')?.textContent.includes('Offline: retry')"
    );
    await js(
      `(()=>{const el=document.querySelector('#large-stream-test .commit-diff-stream');el.dispatchEvent(new WheelEvent('wheel',{deltaY:-100000,bubbles:true}));el.scrollTop=0;el.focus()})()`
    );
    await wait(
      "document.querySelector('#large-stream-test .commit-stream-row[data-active=true]')?.dataset.file==='src/file000.ts'"
    );
    assert.ok((await js<number>("document.querySelectorAll('#large-stream-test .commit-stream-row').length")) < 16);
    await capture('continuous-files');
    await js(
      `(()=>{const input=document.querySelector('#large-stream-test .changes-file-actions input');input.click()})()`
    );
    await wait(
      `(document.querySelector('#large-stream-test [data-file="src/file000.ts"] .changes-code')?.getClientRects().length ?? 0)===0`
    );
    await js(
      `(()=>{const input=document.querySelector('#large-stream-test .changes-tree-controls input[type=checkbox]');input.click()})()`
    );
    await wait(`!document.querySelector('#large-stream-test [data-file="src/file000.ts"]')`);
    // Real API cap: keep 3,000 usable files, isolate a failed stack member,
    // and never let viewing the available subset imply complete review coverage.
    await js(String.raw`(async()=>{
      const {mountLargeComparison}=await import('/tests/fixtures/commit-stream.tsx');
      const {inspectionData}=await import('/lib/inspection-cache.ts');inspectionData.stop();
      const queue=await window.electronAPI.workbenchQueue();
      const template=queue.items[0].subject.members[0];
      const members=[9901,9902,9903].map(number=>({...template,number,url:'https://github.com/klang/engine/pull/'+number}));
      const original=await window.electronAPI.getPrChanges(template.url);
      window.cappedSnapshot={...original,url:members[1].url,filesTruncated:true,metadata:{...original.metadata,changedFileCount:3237},files:Array.from({length:3000},(_,i)=>({path:'src/file'+String(i).padStart(4,'0')+'.ts',status:'modified',additions:1,deletions:1,changeId:'cap-'+i,patch:'@@ -1 +1 @@\n-old\n+new'}))};
      window.capRecovered=false;window.capOpened=[];window.capReads=[];window.capWait=new Promise(resolve=>window.releaseCap=resolve);
      window.electronAPI.openExternal=async url=>{window.capOpened.push(url)};
      // A shown diff whose contents do not match its patch re-lists its PR's files by itself (lib/stale-diff-refresh.ts),
      // with a recheck. These fixture files never match, so when such a recheck lands depends on which rows have
      // rendered. capReads counts the member loads only; the rechecks are kept apart.
      window.capRechecks=[];
      window.electronAPI.getPrChanges=async (url,refresh,options)=>{
        (options?.recheck?window.capRechecks:window.capReads).push(url);
        if(url===members[0].url&&!window.capRecovered)throw Error('GitHub could not load this data (HTTP 503). Try again after '+new Date(Date.now()+2000).toISOString()+'.');
        if(url===members[1].url){await window.capWait;return window.cappedSnapshot;}
        return {...original,url,files:[{...window.cappedSnapshot.files[0],path:'src/small.ts'}]};
      };
      window.electronAPI.getReviewThreads=async()=>({headSha:original.metadata.headSha,baseSha:original.metadata.baseSha,threads:[]});
      window.electronAPI.getFileClassifications=async()=>({});
      window.capPreferences={...await window.electronAPI.loadPreferences(),diffLayout:'unified',diffAppearance:{contextLines:3}};
      window.capSubject={...queue.items[0].subject,id:'capped-stack-test',kind:'stack',members,edges:[]};
      mountLargeComparison(window.capSubject,window.cappedSnapshot,window.capPreferences,true);
    })()`);
    await wait("document.querySelector('#large-stream-test .changes-progress')?.textContent.includes('/ 1')");
    assert.match(await js<string>("document.querySelector('#large-stream-test').textContent"), /Loading 1 PR/);
    await wait("!![...document.querySelectorAll('#large-stream-test button')].find(b=>b.textContent.includes('Retry available in')&&b.disabled)");
    await wait("!![...document.querySelectorAll('#large-stream-test button')].find(b=>b.textContent==='Waiting for current load…'&&b.disabled)");
    await js("window.deepAll('[role=treeitem]',document.querySelector('#large-stream-test')).find(e=>e.getAttribute('data-item-path')?.endsWith('src/small.ts')).click()");
    await wait("document.querySelector('#large-stream-test .commit-stream-row[data-active=true]')?.dataset.file.includes('#9903')");
    await js('window.releaseCap()');
    await wait("document.querySelector('#large-stream-test .changes-progress')?.textContent.includes('/ 3001')");
    await wait("document.querySelector('#large-stream-test')?.textContent.includes('Showing 3,000 of 3,237 files')");
    assert.match(await js<string>("document.querySelector('#large-stream-test').textContent"), /Could not update PR #9901/);
    assert.ok((await js<number>("document.querySelectorAll('#large-stream-test .commit-stream-row').length")) < 16);
    assert.match(await js<string>("document.querySelector('#large-stream-test .commit-stream-row[data-active=true]').dataset.file"), /^03 · .*#9903/,
      'Arriving members preserve the selected file and stack numbering');
    await js("[...document.querySelectorAll('#large-stream-test .changes-notice button')].find(b=>b.textContent==='Open on GitHub').click()");
    assert.deepEqual(await js('window.capOpened'), ['https://github.com/klang/engine/pull/9902/files']);
    await capture('capped-stack');
    await wait("[...document.querySelectorAll('#large-stream-test button')].some(b=>b.textContent==='Retry this PR'&&!b.disabled)");
    await js("window.capRecovered=true;window.capReads=[];[...document.querySelectorAll('#large-stream-test button')].find(b=>b.textContent==='Retry this PR').click()");
    await wait("document.querySelector('#large-stream-test .changes-progress')?.textContent.includes('/ 3002')");
    await wait("!document.querySelector('#large-stream-test')?.textContent.includes('Could not update PR #9901')");
    assert.deepEqual(await js('window.capReads'), ['https://github.com/klang/engine/pull/9901'], 'Retry only the failed member');
    await viewport(1024, 768);
    const ratio = await js<number>('devicePixelRatio');
    window.webContents.setZoomFactor(2);
    await wait(`Math.abs(devicePixelRatio-${ratio * 2})<0.01`);
    await capture('capped-stack-zoom');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth+1'), true, 'No document overflow at 200% zoom');
    window.webContents.setZoomFactor(1);
    await viewport(1280, 800);
    await js(`(async()=>{
      const {mountLargeComparison}=await import('/tests/fixtures/commit-stream.tsx');
      const {markFileViewed}=await import('/lib/file-view-progress.ts');
      const {fileRevisionKey}=await import('/lib/pr-changes.ts');
      const snapshot={...window.cappedSnapshot,files:[window.cappedSnapshot.files[0]]};
      const subject={...window.capSubject,id:'partial-completion-test',kind:'pr',members:[window.capSubject.members[1]]};
      await markFileViewed(fileRevisionKey(snapshot.url,snapshot.files[0].path,snapshot.metadata.baseSha,snapshot.metadata.headSha),true);
      window.electronAPI.getPrChanges=async()=>snapshot;
      mountLargeComparison(subject,snapshot,window.capPreferences);
    })()`);
    await wait("document.querySelector('#large-stream-test .commit-viewed-complete strong')?.textContent==='All available files viewed'");
    assert.match(await js<string>("document.querySelector('#large-stream-test .commit-viewed-complete').textContent"), /not the complete change/);
    // Since you viewed (lib/since-viewed.ts): a file marked Viewed at one revision and changed at the next marks the
    // lines changed since, notes the lines removed since, and its hunk header's label goes to the first of them.
    await js("(async()=>{await (await import('/tests/fixtures/since-viewed.ts')).mountSinceViewed()})()");
    const sinceRows = "window.deepAll('[data-line][data-since-line]',document.querySelector('#large-stream-test')).map(e=>Number(e.dataset.line))";
    await wait(`${sinceRows}.length===3`);
    assert.deepEqual(await js(sinceRows), [11, 22, 23], 'The lines changed since the viewed revision are marked');
    assert.equal(
      await js("window.deepAll('[data-line][data-since-line]',document.querySelector('#large-stream-test'))[0].getAttribute('aria-description')"),
      'Changed since you viewed.'
    );
    await wait("document.querySelector('#large-stream-test [data-since-removed]')?.textContent==='3 lines removed since you viewed'");
    // Focus shows the removed lines.
    await js("document.querySelector('#large-stream-test [data-since-removed-show]').focus()");
    await wait("document.querySelector('.diff-since-removed')?.textContent.includes('const step31 = queue.take(31);')");
    await js("document.querySelector('#large-stream-test [data-since-removed-show]').blur()");
    await js("(()=>{const s=document.querySelector('#large-stream-test .commit-diff-stream');s.scrollTop=s.scrollHeight})()");
    await js("document.querySelector('#large-stream-test button.diff-gap-since').click()");
    await waitSettled(window.webContents, 'changes-jump');
    const sinceTop = `(()=>{const row=window.deepAll('[data-line="11"][data-since-line]',document.querySelector('#large-stream-test'))[0];const s=document.querySelector('#large-stream-test .commit-diff-stream').getBoundingClientRect();const r=row.getBoundingClientRect();return r.top>=s.top&&r.bottom<=s.top+s.height/2})()`;
    assert.equal(await js(sinceTop), true, 'Changed since you viewed goes to the first changed line');
    // y goes on to the next run (the key's own wiring needs a workspace; the fixture mounts outside one).
    await js("(async()=>{(await import('/lib/since-viewed-nav.ts')).stepSinceViewed(document,1)})()");
    await waitSettled(window.webContents, 'changes-jump');
    assert.equal(
      await js(`(()=>{const row=window.deepAll('[data-line="22"][data-since-line]',document.querySelector('#large-stream-test'))[0];const s=document.querySelector('#large-stream-test .commit-diff-stream').getBoundingClientRect();const r=row.getBoundingClientRect();return r.top>=s.top&&r.bottom<=s.top+s.height/2})()`),
      true,
      'y goes to the next line changed since you viewed'
    );
    await capture('since-viewed');
    // Code-class tags (lib/hunk-tags.ts), with `hunk-tags` on the parity fixture: the PR's explanation tags src/scope.ts's
    // first hunk Security and its second API. Changes finds them by place and shows the same chips; "Show only:
    // Security" in the file filter keeps that hunk, folds the others to one bar, and hides files without one.
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&syntax-scope&explanation-parity&hunk-tags`);
    await waitForWorkbenchQueue(window.webContents);
    await js(
      "window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];void 0"
    );
    // The explanation is the stack's: its Changes, as the parity suite reaches them.
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(window.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    // Section 4's gap over code it leaves out opens src/scope.ts in its PR's Changes (the whole stack's combined diff
    // is not one PR's own changes, so it shows rule tags only, as it shows no Focused sections markers).
    await js(`window.selectOption('[aria-label="Explanation section"]', '4')`);
    const leftOut = `document.querySelector('[data-explanation-section="4"] .review-file-group:is([data-file-path="src/scope.ts"],[data-file-path$="/src/scope.ts"]) button[data-hidden-target="outside"]')`;
    await wait(`!!${leftOut}`);
    // That gap also heads the test slice's hunk: what it leaves out leads the bar in a segment of its own, and the
    // slice's chip, lines and counts follow it, never inside it.
    const gapBar = `${leftOut}.closest('.diff-gap[data-hunk-header]')`;
    await wait(`!!${gapBar}?.querySelector('.hunk-tag')`);
    const gap = await js<{ inLead: boolean; chip?: string; chipInLead: boolean; rangeInLead: boolean; after: boolean; range?: string }>(
      `(()=>{const b=${gapBar};const lead=b.querySelector('.diff-gap-lead');const chip=b.querySelector('.hunk-tag');const range=b.querySelector('[data-hunk-range]');
        return {inLead:!!lead&&lead.contains(${leftOut}),chip:chip?.dataset.hunkTag,chipInLead:!!lead?.contains(chip),rangeInLead:!!lead?.contains(range),
          after:!!lead&&!!(lead.compareDocumentPosition(chip)&Node.DOCUMENT_POSITION_FOLLOWING),range:range?.querySelector('[aria-hidden]')?.textContent}})()`
    );
    assert.equal(gap.inLead, true, `the left-out code leads the bar: ${JSON.stringify(gap)}`);
    assert.equal(gap.chip, 'tests', "the chip is the test slice's");
    assert.ok(gap.range, 'the bar keeps the hunk\'s lines');
    assert.equal(gap.chipInLead || gap.rangeInLead, false, 'the hunk heads its own part of the bar');
    assert.equal(gap.after, true, 'the chip follows what the gap leaves out');
    await js(`${leftOut}.click()`);
    await wait("document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='changes'");
    const scopeRow = '.commit-stream-row:is([data-file="src/scope.ts"],[data-file$="/src/scope.ts"])';
    const tagState = () =>
      js<string>(
        `JSON.stringify({chips:[...document.querySelectorAll('.hunk-tag')].map(c=>(c.closest('.commit-stream-row')?.dataset.file)+':'+c.dataset.hunkTag+':'+c.dataset.tagSource),bars:[...document.querySelectorAll('[data-tag-filtered]')].length,rows:[...document.querySelectorAll('.commit-stream-row')].map(r=>r.dataset.file),menu:document.querySelector('.raw-file-filter-tags')?.textContent})`
      );
    const waitTags = (expression: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw Error(`${error instanceof Error ? error.message : String(error)}\nTag state: ${await tagState()}`);
      });
    const scopeTags = `[...document.querySelectorAll(${JSON.stringify(scopeRow + ' .diff-gap[data-hunk-header] .hunk-tag')})].map(c=>c.dataset.hunkTag)`;
    await waitTags(`${scopeTags}.includes('security')&&${scopeTags}.includes('api')`);
    assert.equal(await js(`${scopeTags}.indexOf('security')<${scopeTags}.indexOf('api')`), true, 'in the order of the hunks');
    assert.match(
      await js<string>(`document.querySelector(${JSON.stringify(scopeRow + ' .hunk-tag[data-hunk-tag=security]')}).title`),
      /^Security: .*explanation/s
    );
    // The same chip as the Explanation's: in the tab order, its meaning its description.
    const securityChip = `document.querySelector(${JSON.stringify(scopeRow + ' .hunk-tag[data-hunk-tag=security]')})`;
    assert.equal(await js(`${securityChip}.tabIndex`), 0);
    assert.match(await js<string>(`document.getElementById(${securityChip}.getAttribute('aria-describedby'))?.textContent ?? ''`), /^Security: /);
    // Focused from the keyboard, the chip of the file's last hunk shows its meaning in a card the file's frame does not
    // clip: above the chip when there is no room below.
    const lastChip = `[...document.querySelectorAll(${JSON.stringify(scopeRow + ' .diff-gap[data-hunk-header] .hunk-tag')})].at(-1)`;
    await js(`${lastChip}.scrollIntoView({block:'center'}); ${lastChip}.focus({focusVisible:true})`);
    // The card and the box that clips it (the nearest ancestor that does not show overflow).
    const cardRects = `(()=>{const chip=${lastChip};const card=chip.nextElementSibling;let c=chip.parentElement;while(c&&getComputedStyle(c).overflowY==='visible')c=c.parentElement;return {display:getComputedStyle(card).display,above:card.hasAttribute('data-above'),card:card.getBoundingClientRect().toJSON(),clip:c?.getBoundingClientRect().toJSON()}})()`;
    const fitCheck = `()=>{const r=${cardRects};return r.display==='block'&&!!r.clip&&r.card.height>0&&r.card.top>=r.clip.top-1&&r.card.bottom<=r.clip.bottom+1}`;
    const fits = `(${fitCheck})()`;
    await wait(fits).catch(async (error: unknown) => {
      throw Error(`${error instanceof Error ? error.message : String(error)}\nCard: ${JSON.stringify(await js(cardRects))}`);
    });
    await js(`${lastChip}.blur()`);
    await capture('hunk-tags');
    await click('Filter files');
    await waitTags("[...document.querySelectorAll('.raw-file-filter-tags label')].some(l=>l.textContent.includes('Security'))");
    await js("[...document.querySelectorAll('.raw-file-filter-tags label')].find(l=>l.textContent.includes('Security')).click()");
    await waitTags(`[...document.querySelectorAll('.commit-stream-row')].length>0&&[...document.querySelectorAll('.commit-stream-row')].every(r=>/(^|\\/)src\\/scope\\.ts$/.test(r.dataset.file))`);
    await waitTags(`document.querySelectorAll(${JSON.stringify(scopeRow + ' [data-tag-filtered=security]')}).length>=1`);
    // The Security hunk shows its code; every other hunk of the file is one bar under its header.
    assert.equal(
      await js(`(()=>{const hunk=document.querySelector(${JSON.stringify(scopeRow + ' .hunk-tag[data-hunk-tag=security]')}).closest('.diff-hunk');return !hunk.querySelector('[data-tag-filtered]')})()`),
      true
    );
    assert.equal(
      await js(`(()=>{const hunk=document.querySelector(${JSON.stringify(scopeRow + ' .hunk-tag[data-hunk-tag=api]')}).closest('.diff-hunk');return !!hunk.querySelector('[data-tag-filtered=security]')})()`),
      true
    );
    // A jump into a folded hunk opens it: the file's outline goes to flush(), in the API hunk.
    await js(`(()=>{const b=[...document.querySelectorAll(${JSON.stringify(scopeRow + ' .diff-outline-go')})].find(e=>e.textContent.includes('flush'));if(!b)throw Error('No flush in the outline');b.click()})()`);
    await waitTags(
      `(()=>{const hunk=document.querySelector(${JSON.stringify(scopeRow + ' .hunk-tag[data-hunk-tag=api]')}).closest('.diff-hunk');return !hunk.querySelector('[data-tag-filtered]')&&window.deepAll('[data-line]',hunk).length>0})()`
    );
    await capture('hunk-tags-show-only');
    await js("document.documentElement.classList.add('dark')");
    await capture('hunk-tags-show-only-dark');
    await js("document.documentElement.classList.remove('dark')");
    // All hunks again.
    await js("[...document.querySelectorAll('.raw-file-filter-tags label')].find(l=>l.textContent.includes('All hunks')).click()");
    await waitTags(`document.querySelectorAll('[data-tag-filtered]').length===0`);
    // Collapse viewed files and Collapse test files (lib/changes-folds.ts): one-shot folds, from the Files menu and the
    // command palette. src/new.ts is a test file by the reader's own classification; src/worker.ts is Viewed.
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary`);
    await waitForWorkbenchQueue(window.webContents);
    await js(
      "window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];window.treeName=e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'');window.openFile=name=>{const row=window.deepAll('[role=treeitem]').find(e=>window.treeName(e)===name);if(!row)throw Error('Missing tree row '+name);row.click()};void 0"
    );
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await clickControl(window.webContents, 'openPr');
    await clickControl(window.webContents, 'changes');
    await wait("window.deepAll('[role=treeitem]').some(e=>window.treeName(e)==='worker.ts')");
    const fileRow = (file: string) => `document.querySelector('.commit-stream-row[data-file="${file}"]')`;
    const folded = (file: string) => `${fileRow(file)}?.querySelector('.commit-stream-file-body')?.hidden`;
    const foldState = () =>
      js<string>(
        `JSON.stringify([...document.querySelectorAll('.commit-stream-row')].map(r=>[r.dataset.file,r.querySelector('.commit-stream-file-body')?.hidden,r.querySelector('.changes-file-actions input')?.checked,!!r.querySelector('[data-folded-show]')]))`
      );
    const waitFold = (expression: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw Error(`${error instanceof Error ? error.message : String(error)}\nFold state: ${await foldState()}`);
      });
    /** Opens the file and sets its Viewed mark. */
    const setViewed = async (name: string, file: string, viewed: boolean) => {
      await js(`window.openFile(${JSON.stringify(name)})`);
      await wait(`!!${fileRow(file)}?.querySelector('.changes-file-actions input')`);
      await js(`(()=>{const input=${fileRow(file)}.querySelector('.changes-file-actions input');if(input.checked!==${viewed})input.click()})()`);
      await wait(`${fileRow(file)}.querySelector('.changes-file-actions input').checked===${viewed}`);
    };
    await setViewed('worker.ts', 'src/worker.ts', true);
    await setViewed('new.ts', 'src/new.ts', false);
    await setViewed('old.ts', 'src/old.ts', false);
    await click('File classification for src/new.ts');
    const testItem = "[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Treat as a test file')";
    await wait(`!!${testItem}`);
    await js(`(()=>{const b=${testItem};b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
    await wait(`[...(${fileRow('src/new.ts')}?.querySelectorAll('.file-kind-tag')??[])].some(t=>t.textContent.trim()==='Test')`);
    await waitFold(`${folded('src/worker.ts')}===true && ${folded('src/new.ts')}===false && ${folded('src/old.ts')}===false`);
    // The Files menu offers Collapse test files, with how many files it folds. Collapse viewed files waits for a Viewed
    // file that shows open: src/worker.ts is collapsed already.
    await click('Filter files');
    await wait("!!document.querySelector('[data-collapse-files]')");
    const collapseButton = (label: string) =>
      `[...document.querySelectorAll('[data-collapse-files] button')].find(b=>b.textContent.startsWith(${JSON.stringify(label)}))`;
    const collapseCountOf = (label: string) => js<string>(`${collapseButton(label)}.querySelector('span').textContent`);
    assert.ok(Number(await collapseCountOf('Collapse test files')) >= 1);
    assert.equal(await js(`!${collapseButton('Collapse viewed files')}`), true, 'no Viewed file shows open');
    await capture('collapse-menu');
    await js(`${collapseButton('Collapse test files')}.click()`);
    await waitFold(`${folded('src/new.ts')}===true && !!${fileRow('src/new.ts')}.querySelector('[data-folded-show]')`);
    // Only the test file folds; it is still not Viewed, and the others are as they were.
    assert.equal(await js(`${fileRow('src/new.ts')}.querySelector('.changes-file-actions input').checked`), false);
    assert.equal(await js(folded('src/old.ts')), false, 'a file that is not a test stays open');
    assert.equal(await js(folded('src/worker.ts')), true);
    await js("document.querySelector('[data-collapse-files]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!document.querySelector('[data-collapse-files]')");
    await capture('collapse-tests');
    // Show file opens it again, as usual.
    await js(`${fileRow('src/new.ts')}.querySelector('[data-folded-show]').click()`);
    await waitFold(`${folded('src/new.ts')}===false && !${fileRow('src/new.ts')}.querySelector('[data-folded-show]')`);
    // The palette offers what the menu offers: Collapse test files, and no Collapse viewed files while every Viewed
    // file is collapsed already. Collapse test files from the palette folds src/new.ts again.
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,ctrlKey:true,bubbles:true}))");
    await wait("!!document.querySelector('[role=dialog] input')");
    await js("(()=>{const input=document.querySelector('[role=dialog] input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'collapse');input.dispatchEvent(new Event('input',{bubbles:true}))})()");
    const option = (label: string) => `[...document.querySelectorAll('[role=option]')].find(o=>o.textContent.includes(${JSON.stringify(label)}))`;
    await wait(`!!${option('Collapse test files')}`);
    assert.equal(await js(`!${option('Collapse viewed files')}`), true, 'no Viewed file shows open');
    await js(`${option('Collapse test files')}.click()`);
    await wait("!document.querySelector('[role=dialog] input')");
    await waitFold(`${folded('src/new.ts')}===true && ${folded('src/worker.ts')}===true && ${folded('src/old.ts')}===false`);
    console.log('PR Changes browser checks passed. Captures:', shots);
  } catch (error) {
    console.error(error);
    await capture('failure');
    console.log(await js('({visibility:document.visibilityState,text:document.body.innerText.slice(-5000)})'));
    console.log(
      await js(
        "window.deepAll?.('[data-column-number]').slice(0,12).map(e=>[e.outerHTML,e.parentElement.outerHTML.slice(0,200)])"
      )
    );
    process.exitCode = 1;
  } finally {
    window.webContents.setZoomFactor(1);
    window.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

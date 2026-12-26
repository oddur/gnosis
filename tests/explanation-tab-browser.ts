import { clickControl, controls } from './workbench-controls';
import { DEFAULT_TEXT_SHARE } from '../lib/explanation-split';
import { callLogExpression, installCallLogExpression, loadWorkbenchPage, waitForWorkbenchQueue, waitSettled, screenshotsEnabled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_e, _l, m) => console.log('renderer:', m));
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = async (expression: string, dump?: string) => {
    for (let i = 0; i < 200; i++) {
      if (await js(expression)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    // The state the timeout leaves, so the CI log alone explains it.
    const state = await js(`(()=>{const member=window.largeExplanationMember;return {
      status:[...document.querySelectorAll('.explanation-status')].map(e=>e.textContent),
      tab:document.querySelector('.pr-overview-tabs [data-state=active]')?.textContent,
      changedFileCount:member?.changedFileCount,starts:window.starts,loads:window.loads,
      previews:window.deepAll?.('[data-check-preview]').map(row=>[row.dataset.filePath,row.dataset.lineNumber]),
      linkedChecks:[...document.querySelectorAll('.linked-check:hover,.linked-check:focus-within')].map(e=>e.innerText),
      text:document.body.innerText.slice(0,3000)${dump ? `,extra:${dump}` : ''}}})()`).catch((error: unknown) => String(error));
    throw Error(`Timed out: ${expression}\n${JSON.stringify(state, null, 2)}`);
  };
  const click = async (label: string) => {
    await wait(
      `[...document.querySelectorAll('button')].some(b=>b.checkVisibility({visibilityProperty:true})&&b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}))`
    );
    await js(
      `(()=>{const b=[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.getBoundingClientRect().width && (b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  };
  const shots = path.resolve('.impeccable/review/explanation');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    await js('document.fonts.ready');
    // Nothing mid-transition (looping spinners aside), so the shot shows the state it is named for.
    await wait(
      "document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getComputedTiming().endTime===Infinity)"
    );
    if (!screenshotsEnabled()) return;
    fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&linked-check`);
    await waitForWorkbenchQueue(win.webContents);
    await js(
      `window.starts=0;window.loads=0;const start=window.electronAPI.startReview,load=window.electronAPI.loadReview;window.electronAPI.startReview=(...a)=>{window.starts++;return start(...a)};window.electronAPI.loadReview=(...a)=>{window.loads++;return load(...a)};window.notifyQueue=()=>window.dispatchEvent(new CustomEvent('fixture-workbench-change'));window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];void 0;`
    );
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(win.webContents, 'openPr');
    await clickControl(win.webContents, 'explanation');
    await wait("!!document.querySelector('.explanation-empty')");
    // The setup form shows in the empty tab; loading it never starts a job.
    await wait("!!document.querySelector('.explanation-empty .explanation-setup-inline .explanation-files-disclosure')");
    assert.equal(await js("!!document.querySelector('.explanation-setup-dialog')"), false);
    assert.equal(await js('window.starts'), 0);
    assert.deepEqual(await js("[...document.querySelectorAll('.pr-overview-tabs button')].map(b=>b.textContent)"), [
      'Conversation',
      'Changes',
      'Commits',
      'Checks',
      'Explanation',
      'Local notes',
    ]);
    await capture('empty');
    await js(`(async()=>{
      const q=await window.electronAPI.workbenchQueue();
      window.largeExplanationMember=q.items.find(i=>i.subject.title.includes('Fix reconnect')).subject.members[0];
      window.originalFileCount=window.largeExplanationMember.changedFileCount;
      window.largeExplanationMember.changedFileCount=3237;window.notifyQueue();
    })()`);
    await wait("document.querySelector('.explanation-status')?.textContent.includes('3,000-file limit')");
    // Too large to explain: the form gives way to the disabled button, so nothing loads its inventory.
    await wait("!document.querySelector('.explanation-setup-inline')");
    assert.equal(
      await js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Generate explanation').disabled"),
      true
    );
    assert.equal(await js('window.starts'), 0, 'Explain the limit before starting a job');
    await capture('large-pr-limit');
    await js('window.largeExplanationMember.changedFileCount=window.originalFileCount;window.notifyQueue()');
    await wait("!document.querySelector('.explanation-status')");
    // A start from the form that fails: the form keeps it, with one error and no page notice.
    await wait("!!document.querySelector('.explanation-setup-inline .explanation-setup-footer')");
    await js(`(()=>{const start=window.electronAPI.startReview;window.electronAPI.startReview=async()=>{window.electronAPI.startReview=start;throw new Error('Synthetic start failure')}})()`);
    await js("[...document.querySelectorAll('.explanation-setup-inline button')].find(b=>b.textContent.trim()==='Generate explanation').click()");
    await wait("document.querySelector('.explanation-setup-inline .explanation-setup-error')?.textContent.includes('Synthetic start failure')");
    assert.equal(await js("!!document.querySelector('.explanation-status')"), false);
    assert.equal(await js('window.starts'), 0);
    await js(
      `(async()=>{const q=await window.electronAPI.workbenchQueue();q.items.find(i=>i.subject.title.includes('Fix reconnect')).review={id:'failed-first-review',prUrl:'https://github.com/klang/engine/pull/150',prTitle:'Fix reconnect',author:'lena',status:'failed',savedAt:new Date().toISOString()};window.notifyQueue();})()`
    );
    await wait("document.querySelector('.explanation-status')?.textContent.includes('Try generating it again')");
    // A failed build (here after the form's failed start) shows the page notice only, not the form beside it.
    assert.equal(await js("!!document.querySelector('.explanation-setup-inline')"), false);
    assert.equal(
      await js("document.querySelector('.explanation-status').textContent.includes('saved version')"),
      false
    );
    await capture('failed-first-generation');
    // Generation shows its stages as Task Rows, built from the same events the main process reduces.
    await js(`(async()=>{
      window.fill=(selector,value)=>{const el=document.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))};
      window.originalListActivity=window.electronAPI.listActivity;
      window.originalActivityListener=window.electronAPI.onActivityChanged;
      window.originalLoadReview=window.electronAPI.loadReview;
      window.originalLoadDraft=window.electronAPI.loadDraftReview;
      // The progress stream can arrive before a draft is available. Keep the stages readable.
      window.electronAPI.loadDraftReview=async()=>null;
      window.generationListeners=new Set();
      window.electronAPI.onActivityChanged=callback=>{window.generationListeners.add(callback);return ()=>window.generationListeners.delete(callback)};
      window.progressModel=await import('/lib/explanation-progress.ts');
      window.buildState=window.progressModel.initialExplanationProgress();
      window.generationTask={id:'review:first-generation',kind:'review',prUrl:'https://github.com/klang/engine/pull/150',title:'#150 Fix reconnect handling after transport shutdown',reviewId:'first-generation',status:'running',detail:'Writing topics',progress:{completed:1,total:3},startedAt:new Date(Date.now()-102000).toISOString(),updatedAt:new Date().toISOString(),canCancel:true,canRetry:false};
      window.emit=(...events)=>{for(const e of events){window.buildState=window.progressModel.reduceExplanationProgress(window.buildState,e);if(e.type==='phase')window.generationTask.detail=e.phase}window.generationTask.steps=window.progressModel.explanationSteps(window.buildState);window.generationTask.updatedAt=new Date().toISOString();window.generationListeners.forEach(f=>f())};
      window.electronAPI.listActivity=async()=>[{...window.generationTask,reviewId:'different-review',detail:'Wrong review',steps:undefined},structuredClone(window.generationTask)];
      const q=await window.electronAPI.workbenchQueue();
      q.items.find(i=>i.subject.title.includes('Fix reconnect')).review={id:'first-generation',prUrl:'https://github.com/klang/engine/pull/150',prTitle:'Fix reconnect',author:'lena',status:'generating',savedAt:new Date().toISOString()};window.notifyQueue();
    })()`);
    // A task without structured steps still renders rows from its single progress line.
    await wait(
      "[...document.querySelectorAll('.explanation-generating .task-row[data-status=running]')].some(r=>r.textContent.includes('Write topics')&&r.textContent.includes('1 of 3'))"
    );
    assert.equal(
      await js("document.querySelector('.explanation-generating').textContent.includes('Wrong review')"),
      false
    );
    assert.equal(await js("!!document.querySelector('.explanation-empty')"), false);
    assert.match(await js<string>("document.querySelector('.explanation-build-elapsed').textContent"), /^1m 4\ds$/);
    await js(`window.activityReads=0;window.activityWaiters=[];
      window.electronAPI.listActivity=()=>{window.activityReads++;return new Promise(resolve=>window.activityWaiters.push(()=>resolve([structuredClone(window.generationTask)])))};
      for(let i=0;i<100;i++)window.generationListeners.forEach(f=>f());void 0;`);
    const burstReads = await js<number>('window.activityReads');
    console.log('Generation activity requests for 100 synchronous updates:', burstReads);
    await js(
      // IPC returns a copy, so in-place edits below arrive as new tasks.
      `window.electronAPI.listActivity=async()=>{window.activityReads++;return [structuredClone(window.generationTask)]};window.activityWaiters.forEach(resolve=>resolve());void 0;`
    );
    const settledReads = await js<number>('window.activityReads');
    console.log('Generation activity requests including catch-up:', settledReads);
    if (process.env.GNOSIS_GENERATION_BENCH_ONLY) {
      app.exit(0);
      return;
    }

    assert.equal(burstReads, 1, 'Coalesce bursts while an activity request is in flight');
    assert.equal(settledReads, 2, 'One catch-up fetch receives the latest activity after a burst');
    // Structured events: context, the planned topics in order, then each topic's own status.
    await js(`window.emit(
      {type:'phase',phase:'Fetching PR data'},{type:'context',files:48,imports:12},{type:'phase',phase:'Building context'},
      {type:'phase',phase:'Planning review structure'},
      {type:'plan',topics:[{id:'slide-1',title:'Retry scheduling moves to the consumer'},{id:'slide-2',title:'Delivery counts no longer burn on transient errors'},{id:'slide-3',title:'Backoff configuration'},{id:'slide-4',title:'Metrics and alerts'},{id:'slide-5',title:'Tests'}]},
      {type:'phase',phase:'Writing topics',completed:0,total:5},
      {type:'topic',id:'slide-1',status:'writing'},{type:'topic',id:'slide-2',status:'writing'},{type:'topic',id:'slide-3',status:'writing'},
      {type:'topic',id:'slide-1',status:'done'},{type:'topic',id:'slide-2',status:'done'},
      {type:'reuse',note:'Kept 3 of 5 sections · rewrote 2'})`);
    await wait("document.querySelectorAll('.explanation-generating .task-subrows > .task-row').length===5");
    const buildRows = await js<string[]>(
      "[...document.querySelectorAll('.explanation-generating .explanation-build-rows > .task-row')].map(r=>r.dataset.status+':'+r.querySelector('.task-row-title').textContent+':'+(r.querySelector(':scope > .task-row-line > .task-row-meta')?.textContent??''))"
    );
    // An update after a push (lib/explanation-reuse.ts) says in one line what it kept, right after reading the PR: its
    // counts are what the event said.
    assert.deepEqual(buildRows[1].match(/\d+/g), ['3', '5', '2']);
    assert.ok(buildRows[1].startsWith('done:'));
    assert.deepEqual(
      buildRows.filter((_, index) => index !== 1),
      [
        'done:Read PR and context:48 files · 12 imports',
        'done:Planned 5 topics:',
        'running:Write topics:2 of 5',
        'queued:Check explanation text:',
        'queued:Write overview:',
        'queued:Render code:',
      ]
    );
    assert.equal(
      await js("[...document.querySelectorAll('.explanation-generating button')].filter(b=>b.textContent==='Read').length"),
      2,
      'Each finished topic can be read at once'
    );
    assert.equal(
      await js("document.querySelector('.explanation-build [role=status]').textContent"),
      'Writing topics',
      'Announce the phase, not each tick'
    );
    await capture('generating-topics');
    await js("document.documentElement.classList.add('dark')");
    await capture('generating-topics-dark');
    await js("document.documentElement.classList.remove('dark')");
    // A topic's own failure is inline on its row, with the real error, while the rest keep writing.
    await js(
      "window.emit({type:'topic',id:'slide-4',status:'failed',error:'Anthropic API: overloaded (529). The topic was not written.'})"
    );
    await wait(
      "document.querySelector('.explanation-generating .task-subrows .task-row[data-status=failed] .task-row-error')?.textContent.includes('overloaded (529)')"
    );
    assert.equal(
      await js("document.querySelector('.explanation-generating').textContent.includes('could not be completed')"),
      false
    );
    await capture('topic-failed');
    // The same rows are the explanation's expanded view in Activity, opened from the title bar capsule.
    await wait("document.querySelector('.activity-capsule')?.getAttribute('aria-label')?.includes('1 running')");
    await js("document.querySelector('.activity-capsule').click()");
    await wait("!!document.querySelector('.activity-drawer .activity-task .task-subrows .task-subrows .task-row[data-status=failed]')");
    assert.match(
      await js<string>("document.querySelector('.activity-drawer .activity-task').textContent"),
      /Fix reconnect.*Explanation · klang\/engine #150.*Write topics.*2 of 5 · 1 failed/
    );
    // The PR number moves into the source line. The tooltip keeps the original title.
    assert.equal(await js("document.querySelector('.activity-drawer .activity-actions')?.textContent.includes('View PR')"), true);
    assert.equal(
      await js("(()=>{const h=document.querySelector('.activity-drawer .activity-task .activity-title');return h.closest('button').title==='#150 '+h.textContent&&h.getClientRects().length===1&&getComputedStyle(h).whiteSpace==='nowrap'})()"),
      true
    );
    await capture('activity-open');
    await js("document.documentElement.classList.add('dark')");
    await capture('activity-open-dark');
    await js("document.documentElement.classList.remove('dark')");
    await js("document.querySelector('.activity-drawer').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!document.querySelector('.activity-drawer') && document.activeElement===document.querySelector('.activity-capsule')");
    // Lost progress keeps the last rows and offers a retry.
    await js(
      "window.electronAPI.listActivity=async()=>{throw Error('Activity unavailable')};window.generationListeners.forEach(f=>f())"
    );
    await wait("document.querySelector('.explanation-generating')?.textContent.includes('Progress unavailable')");
    await capture('generation-progress-unavailable');
    await js('window.electronAPI.listActivity=async()=>[structuredClone(window.generationTask)];void 0;');
    await click('Retry progress');
    await wait("!document.querySelector('.explanation-build-notice') && !!document.querySelector('.explanation-generating .task-row')");
    // A failed build keeps its rows: the failed stage and topic show their errors and Retry reuses written topics.
    await js(`(async()=>{
      window.firstState=window.buildState;window.firstTask=structuredClone(window.generationTask);
      window.buildState=window.progressModel.initialExplanationProgress();
      window.generationTask={...window.generationTask,id:'review:failed-build',reviewId:'failed-build',status:'running',canCancel:true,canRetry:false,startedAt:new Date(Date.now()-251000).toISOString()};
      window.emit({type:'phase',phase:'Building context'},{type:'plan',topics:[{id:'slide-1',title:'Retry scheduling moves to the consumer'},{id:'slide-2',title:'Metrics and alerts'}]},{type:'phase',phase:'Writing topics',completed:0,total:2},{type:'topic',id:'slide-1',status:'done'},{type:'topic',id:'slide-2',status:'failed',error:'Anthropic API: overloaded (529).'},{type:'finish',status:'failed',error:'1 of 2 topics saved. Retry this explanation to reuse completed topics. Anthropic API: overloaded (529).'});
      Object.assign(window.generationTask,{status:'failed',canCancel:false,canRetry:true,detail:'1 of 2 topics saved.',updatedAt:new Date().toISOString()});
      window.retries=[];window.originalActivityAction=window.electronAPI.activityAction;window.electronAPI.activityAction=async(id,action)=>{window.retries.push(id+':'+action)};
      const q=await window.electronAPI.workbenchQueue();
      q.items.find(i=>i.subject.title.includes('Fix reconnect')).review={id:'failed-build',prUrl:'https://github.com/klang/engine/pull/150',prTitle:'Fix reconnect',author:'lena',status:'failed',error:'1 of 2 topics saved.',savedAt:new Date().toISOString()};window.notifyQueue();
    })()`);
    await wait("!!document.querySelector('.explanation-build[data-status=failed]')");
    assert.match(
      await js<string>("document.querySelector('.explanation-build-rows > .task-row[data-status=failed] > .task-row-error').textContent"),
      /1 of 2 topics saved/
    );
    assert.match(
      await js<string>("document.querySelector('.task-subrows .task-row[data-status=failed]').textContent"),
      /Metrics and alerts.*Retry.*overloaded \(529\)/
    );
    assert.equal(await js("document.querySelector('.explanation-build [role=status]')?.textContent"), 'Explanation failed at Write topics');
    await capture('failed-build');
    await js("document.documentElement.classList.add('dark')");
    await capture('failed-build-dark');
    await js("document.documentElement.classList.remove('dark')");
    await click('Retry Metrics and alerts. Topics already written are reused.');
    await wait("window.retries[0]==='review:failed-build:retry'");
    // Back to the running build.
    await js(`(async()=>{
      window.electronAPI.activityAction=window.originalActivityAction;
      window.buildState=window.firstState;window.generationTask=window.firstTask;
      const q=await window.electronAPI.workbenchQueue();
      q.items.find(i=>i.subject.title.includes('Fix reconnect')).review={id:'first-generation',prUrl:'https://github.com/klang/engine/pull/150',prTitle:'Fix reconnect',author:'lena',status:'generating',savedAt:new Date().toISOString()};window.notifyQueue();
      window.emit();
    })()`);
    await wait("document.querySelectorAll('.explanation-generating .task-subrows .task-row[data-status=failed]').length===1 && !document.querySelector('.explanation-build[data-status=failed]')");
    // Read early: the first available topic opens automatically. The rest keep their place.
    await js(`(async()=>{
      const base=await window.originalLoadReview('workbench-review');
      window.draftReads=0;
      window.draftReview=()=>({...structuredClone(base),reviewId:'first-generation',draft:{completed:1,total:3},slides:[
        {...structuredClone(base.slides[0]),id:'slide-1',slideNumber:1,title:'Retry scheduling moves to the consumer'},
        {id:'slide-2',slideNumber:2,title:'Delivery counts no longer burn on transient errors',slideType:'feature',narrative:'',reviewFocus:null,diffHunks:[],contextSnippets:[],affectedFiles:[],dependsOn:[],draftStatus:'writing'},
        {id:'slide-3',slideNumber:3,title:'Metrics and alerts',slideType:'feature',narrative:'',reviewFocus:null,diffHunks:[],contextSnippets:[],affectedFiles:[],dependsOn:[],draftStatus:'failed',draftError:'Anthropic API: overloaded (529).'}]});
      window.electronAPI.loadDraftReview=async id=>{window.draftReads++;return id==='first-generation'?window.draftReview():null};
      window.emit({type:'plan',topics:window.draftReview().slides.map(({id,title})=>({id,title}))},
        {type:'topic',id:'slide-1',status:'done'},{type:'topic',id:'slide-2',status:'writing'},
        {type:'topic',id:'slide-3',status:'failed',error:'Anthropic API: overloaded (529).'});
      window.electronAPI.loadReview=async id=>id==='first-generation'?{...structuredClone(base),reviewId:'first-generation'}:window.originalLoadReview(id);
    })()`);
    await wait("!!document.querySelector('.explanation-reader') && document.querySelectorAll('.draft-topic').length===2");
    assert.match(await js<string>("document.querySelector('.explanation-status').textContent"), /Draft/);
    assert.match(await js<string>("document.querySelector('.explanation-live-status').textContent"), /1 of 3 ready/);
    assert.equal(await js("document.querySelector('.explanation-build-inline')"), null);
    await js("document.querySelector('.explanation-reader').dataset.kept='yes'");
    // The error shows once, on its progress row; the reader keeps a quiet placeholder.
    assert.match(
      await js<string>("document.querySelector('.draft-topic[data-draft-status=failed]').textContent"),
      /This topic wasn’t written\.See progress/
    );
    assert.equal(await js("document.querySelector('.explanation-reader').textContent.includes('overloaded')"), false);
    await capture('read-early');
    await click('See progress');
    await wait("!!document.querySelector('.explanation-build-inline .task-row')");
    await capture('read-early-progress');
    await wait("document.activeElement?.getAttribute('aria-label')==='Close progress'");
    // A question stays with its topic while the live build occupies the same edge.
    await js("document.querySelector('.explanation-build-inline [data-dock-panel=chat]').click()");
    await wait("!!document.querySelector('.chat-sheet textarea') && !document.querySelector('.explanation-build-inline')");
    await js("window.fill('.chat-sheet textarea','Does this retry twice?')");
    await js("document.querySelector('.chat-sheet [data-dock-panel=progress]').click()");
    await wait("document.activeElement?.getAttribute('aria-label')==='Close progress' && !document.querySelector('.chat-sheet') && !!document.querySelector('[data-dock-panel=chat] .dock-draft')");
    await js("document.querySelector('.explanation-build-inline [data-dock-panel=chat]').click()");
    await wait("document.querySelector('.chat-sheet textarea')?.value==='Does this retry twice?'");
    await js("document.querySelector('.chat-sheet [data-dock-panel=progress]').click()");
    await wait("document.activeElement?.getAttribute('aria-label')==='Close progress'");
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!document.querySelector('.explanation-build-inline') && document.activeElement?.getAttribute('aria-expanded')==='false'");
    await click('Show progress');
    await click('Read Retry scheduling moves to the consumer');
    await wait("!document.querySelector('.explanation-build-inline')");
    // The next finished topic refreshes the draft in place.
    const reads = await js<number>('window.draftReads');
    await js(`(()=>{
      const earlier=window.draftReview;
      window.draftReview=()=>{
        const draft=earlier();
        draft.slides[2]={...structuredClone(draft.slides[0]),id:'slide-3',slideNumber:3,title:'Metrics and alerts'};
        draft.draft.completed=2;
        return draft;
      };
      window.emit({type:'topic',id:'slide-3',status:'done'});
    })()`);
    await wait(`window.draftReads>${reads} && document.querySelectorAll('.draft-topic').length===1`);
    assert.equal(await js("document.querySelector('.explanation-reader')?.dataset.kept"), 'yes');
    // Completion swaps the saved explanation in, keeping the reader mounted.
    await js(`(async()=>{
      window.emit({type:'finish',status:'completed'});
      window.generationTask.status='completed';
      const q=await window.electronAPI.workbenchQueue();
      q.items.find(i=>i.subject.title.includes('Fix reconnect')).review.status='completed';window.notifyQueue();
    })()`);
    await wait("!document.querySelector('.draft-topic') && !document.querySelector('.explanation-status .loading-indicator')");
    assert.equal(await js("document.querySelector('.explanation-reader')?.dataset.kept"), 'yes', 'Updated in place');
    await capture('completed-in-place');
    await js(`(async()=>{
      const q=await window.electronAPI.workbenchQueue();
      q.items.find(i=>i.subject.title.includes('Fix reconnect')).review={id:'failed-first-review',prUrl:'https://github.com/klang/engine/pull/150',prTitle:'Fix reconnect',author:'lena',status:'failed',savedAt:new Date().toISOString()};window.notifyQueue();
    })()`);
    await wait("!document.querySelector('.explanation-generating')");
    await js(
      'window.electronAPI.listActivity=window.originalListActivity;window.electronAPI.onActivityChanged=window.originalActivityListener;window.electronAPI.loadReview=window.originalLoadReview;window.electronAPI.loadDraftReview=window.originalLoadDraft;void 0;'
    );
    // Existing viewer drafts migrate to the shared per-PR store, with revision and source intact.
    await js(`(async()=>{
      window.savedReview=await window.electronAPI.loadReview('workbench-review');
      const r=window.savedReview, m=r.snapshot.subject.members[1], h=r.slides[0].diffHunks[0];
      localStorage.setItem('gnosis-drafts:'+r.snapshot.subject.id+':'+r.snapshot.fingerprint, JSON.stringify([{id:'legacy-comment',filePath:h.filePath,line:2,side:'RIGHT',body:'Keep the queue slot on cancellation.',hunkHeader:h.hunkHeader,codeSnippet:'const slot = await queue.acquire();',slideIndex:1}]));
      const read=window.electronAPI.getPrChanges;
      window.electronAPI.getPrChanges=async url=>{const s=await read(url);return url===m.url?{...s,files:[{path:'src/command-queue.ts',status:'modified',additions:6,deletions:1,changeId:'queue-v1',patch:h.hunkHeader+'\\n'+h.content}]}:s};
      await (await import('/lib/inspection-cache.ts')).inspectionData.readChanges(m,true);
      window.reviewWrites=[];window.electronAPI.submitReview=async r=>{window.reviewWrites.push(r);return {reviewUrl:r.prUrl+'#review',droppedCommentCount:0}};
      window.chatRequests=[];window.electronAPI.onChatProgress=callback=>{window.chatProgress=callback};window.electronAPI.offChatProgress=()=>{window.chatProgress=undefined};
      window.electronAPI.sendSlideChat=request=>{window.chatRequests.push(request);return new Promise((resolve,reject)=>{window.chatFinish=resolve;window.chatFail=reject})};
      window.failDiffSave=false;const savePreferences=window.electronAPI.savePreferences;
      window.electronAPI.savePreferences=async prefs=>{/* timing-ok: latency */await new Promise(r=>setTimeout(r,30));if(window.failDiffSave)throw Error('Disk full');return savePreferences(prefs)};

    })()`);
    await clickControl(win.webContents, 'queue');
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await clickControl(win.webContents, 'openExplanation');
    await wait(
      "document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='explanation' && !!document.querySelector('.explanation-reader')"
    );
    assert.equal(await js("document.querySelectorAll('.pr-overview-switch').length"), 0);
    assert.equal(await js("[...document.querySelectorAll('h1')].filter(h=>h.checkVisibility()).length"), 1);
    assert.equal(await js('window.starts'), 0);
    await capture('overview');
    assert.equal(await js("document.querySelector('.explanation-reading-help').open"), false);
    await js("document.querySelector('.explanation-reading-help summary').click()");
    assert.match(
      await js<string>("document.querySelector('.explanation-reading-help').textContent"),
      /shared with Changes/
    );
    await capture('reading-help');
    await js("document.querySelector('.explanation-reading-help summary').click()");
    assert.equal(
      await js(
        "[...document.querySelectorAll('.explanation-reader button')].filter(b=>b.textContent.trim()==='Ask a question').length"
      ),
      1
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('.explanation-section button')].some(b=>b.textContent.trim()==='Ask a question')"
      ),
      false
    );
    // Share, in plain sight on the toolbar: an outline button named Share, which opens the Share link dialog. Its label
    // shows in a wide reader and hides in a narrow one (checked at those widths below); the name stays Share.
    const share = "document.querySelector('.review-toolbar [data-share-open]')";
    const shareLabel = `${share}?.querySelector('.explanation-share-label')?.checkVisibility()`;
    assert.equal(await js(`${share}?.checkVisibility()&&${share}.getAttribute('aria-label')==='Share'&&!${share}.disabled`), true, 'the Share button');
    assert.equal(await js(`${share}.dataset.variant`), 'outline', 'outline, not a second filled action');
    await js(`${share}.click()`);
    await wait("document.querySelector('.share-link-dialog[data-share-state]')?.dataset.shareState==='signed-out'");
    // Switching destinations keeps a no-code choice and encryption, even before signing in to share.
    const switchDelivery = (mode: 'file' | 'link') =>
      js(`document.querySelector('.delivery-dialog[data-state=open] .delivery-modes button:${mode === 'file' ? 'last' : 'first'}-child').click()`);
    const exportDialog = "document.querySelector('.explanation-export-dialog[data-state=open]')";
    const noCode = `${exportDialog}?.querySelector('[data-code=none]')`;
    await switchDelivery('file');
    await wait(`!!${noCode}`);
    await js(`${noCode}.click()`);
    await js(`${exportDialog}.querySelector('[data-encrypt-toggle]').click()`);
    const protectedFile = `${noCode}?.getAttribute('aria-checked')==='true' && ${exportDialog}.querySelector('[data-encrypt-toggle]').checked`;
    await wait(protectedFile);
    await switchDelivery('link');
    await wait("document.querySelector('.share-link-dialog[data-state=open]')?.dataset.shareState==='signed-out'");
    await switchDelivery('file');
    await wait(protectedFile);
    await switchDelivery('link');
    await wait("document.querySelector('.share-link-dialog[data-state=open]')?.dataset.shareState==='signed-out'");
    await js("[...document.querySelectorAll('.share-link-dialog button')].find(b=>b.textContent.trim()==='Cancel').click()");
    await wait("!document.querySelector('.share-link-dialog')");
    assert.equal(await js('document.querySelector(\'[aria-label="Previous section"]\').disabled'), true);
    // Next names its shortcut, as Previous does.
    assert.match(await js<string>("document.querySelector('.explanation-next-section').title"), /J\)$/);
    await click('Next section');
    await wait("document.querySelector('[aria-label=\"Explanation section\"]').value==='1'");
    await click('Next section');
    await wait("document.querySelector('[aria-label=\"Explanation section\"]').value==='2'");
    await click('Previous section');
    await wait("document.querySelector('[aria-label=\"Explanation section\"]').value==='1'");
    await wait("!!document.querySelector('.review-narrative')");
    await wait("document.querySelector('.pending-comment-block')?.textContent.includes('Keep the queue slot')");
    // Dragging over line numbers in an explanation diff selects a range and begins a comment on it, as in Changes.
    {
      // The section's new lines, in the reader's first diff that shows them.
      const number = (line: number) =>
        `window.deepAll('[data-column-number="${line}"][data-line-type="change-addition"]').find(e=>e.getRootNode().host?.closest('.explanation-reader'))`;
      await wait(`!!${number(5)}&&!!${number(7)}`);
      await js(`${number(5)}.scrollIntoView({block:'center',behavior:'instant'});null`);
      // Read once both lines are in view and hold still between two reads.
      await wait(
        `(()=>{const r=[${number(5)},${number(7)}].map(e=>e.getBoundingClientRect());const key=r.map(b=>b.top+','+b.left).join(';');const still=window.rangeRects===key;window.rangeRects=key;return still&&r.every(b=>b.top>=0&&b.bottom<=innerHeight)})()`
      );
      const points = await js<{ x: number; y: number }[]>(
        `[${number(5)},${number(7)}].map(e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})`
      );
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
      const mouse = (type: string, { x, y }: { x: number; y: number }, extra = {}) =>
        win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
      await mouse('mouseMoved', points[0], { button: 'none' });
      await mouse('mousePressed', points[0], { clickCount: 1, buttons: 1 });
      await mouse('mouseMoved', points[1], { buttons: 1 });
      await mouse('mouseReleased', points[1], { clickCount: 1 });
      await wait("[...document.querySelectorAll('textarea[aria-label=Comment]')].some(t=>t.closest('.border')?.textContent.includes('Comment on new lines 5–7'))");
      assert.deepEqual(
        await js("[...new Set(window.deepAll('[data-column-number][data-selected-line][data-line-type=change-addition]').map(e=>e.getAttribute('data-column-number')))]"),
        ['5', '6', '7']
      );
      await js("document.querySelector('textarea[aria-label=Comment]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
      await wait("!document.querySelector('textarea[aria-label=Comment]')");
    }
    // Interrupted output remains visibly incomplete and can retry without duplicating the question.
    await click('Ask a question');
    await wait("!!document.querySelector('.chat-sheet textarea')");
    await js("window.fill('.chat-sheet textarea','What happens if cancellation interrupts the worker?')");
    await click('Send question');
    await wait('window.chatRequests.length===1');
    await js("window.chatProgress('A partial answer');window.chatFail(Error('Connection interrupted'))");
    await wait("document.querySelector('.chat-sheet [role=alert]')?.textContent.includes('Connection interrupted')");
    assert.equal(await js("document.querySelector('.chat-sheet')?.textContent.includes('A partial answer')"), true);
    await capture('chat-interrupted');
    await click('Retry answer');
    await wait('window.chatRequests.length===2');
    assert.deepEqual(await js('window.chatRequests[1].history'), []);
    await js("window.chatFinish('The queue slot is released in finally.')");
    await wait("document.querySelector('.chat-sheet')?.textContent.includes('The queue slot is released')");
    assert.equal(await js("!!document.querySelector('.chat-sheet [role=alert]')"), false);
    await click('Close chat');
    // Closing the interactive pane must retain an unfinished refinement.
    await click('Open interactive explanation');
    await wait('!!document.querySelector(\'[aria-label="Interactive explanation"]\')');
    await click('Details & refine');
    await wait("!!document.querySelector('#explainer-refinement')");
    await js("window.fill('#explainer-refinement','Show cancellation during a batch — 日本語 🧪')");
    await click('Back to explanation');
    await click('Open interactive explanation');
    await click('Details & refine');
    await wait("!!document.querySelector('#explainer-refinement')");
    assert.equal(
      await js("document.querySelector('#explainer-refinement').value"),
      'Show cancellation during a batch — 日本語 🧪'
    );
    await click('Back to explanation');
    // Rapid diff settings preserve each other; failures retain the choice and offer retry.
    await click('Diff appearance');
    await wait('!!document.querySelector(\'[aria-label="Diff layout"]\')');
    await js(
      `window.selectSetting=(label,value)=>{const el=document.querySelector('[aria-label="'+label+'"]');el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}))};window.selectSetting('Diff layout','split');window.selectSetting('Show surrounding lines','5');`
    );
    await wait(
      "window.electronAPI.loadPreferences().then(p=>p.diffLayout==='split'&&p.diffAppearance.contextLines===5)"
    );
    await js("window.failDiffSave=true;window.selectSetting('Show surrounding lines','10')");
    await wait(
      "document.querySelector('.workbench-review [role=alert]')?.textContent.includes('Could not save your diff settings')"
    );
    await js(
      "document.querySelector('[aria-label=\"Diff appearance\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await capture('diff-settings-save-error');
    await js('window.failDiffSave=false');
    await click('Retry saving diff settings');
    await wait(
      "window.electronAPI.loadPreferences().then(p=>p.diffLayout==='split'&&p.diffAppearance.contextLines===10)"
    );
    await wait("!document.querySelector('.workbench-review [role=alert]')");
    await click('Diff appearance');
    await wait('!!document.querySelector(\'[aria-label="Diff layout"]\')');
    await js("window.selectSetting('Diff layout','unified');window.selectSetting('Show surrounding lines','3')");
    await wait(
      "window.electronAPI.loadPreferences().then(p=>p.diffLayout==='unified'&&p.diffAppearance.contextLines===3)"
    );
    assert.match(
      await js<string>("document.querySelector('.diff-layout-hint').textContent"),
      /Press d to switch, or u and s to choose/,
      'The layout option names its shortcuts'
    );
    await js(
      "document.querySelector('[aria-label=\"Diff appearance\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    // d switches the explanation's diffs and saves the choice as the menu does. The reader keeps their section.
    const pressKey = (key: string) =>
      js<boolean>(
        `(()=>{const e=new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()`
      );
    const reviewLayout = "document.querySelector('.workbench-review').dataset.diffLayout";
    await wait("!document.querySelector('[aria-label=\"Diff layout\"]')");
    await js('document.activeElement?.blur()');
    const readingSection = `(()=>{const c=document.querySelector('.explanation-document');const top=c.getBoundingClientRect().top+1;return [...c.querySelectorAll(':scope > [data-explanation-section]')].filter(s=>s.getBoundingClientRect().top<=top).at(-1)?.dataset.explanationSection})()`;
    // The reader's own scroll ends any position restore still following its anchor; the restore hears it as a scroll
    // event, so read the section once that event has arrived.
    await js(
      "(()=>{const c=document.querySelector('.explanation-document');window.explanationScrolled=false;c.addEventListener('scroll',()=>{window.explanationScrolled=true},{once:true});const before=c.scrollTop;c.scrollTop=600;if(c.scrollTop===before)window.explanationScrolled=true})()"
    );
    await wait('window.explanationScrolled');
    const sectionBefore = await js<string | undefined>(readingSection);
    assert.equal(await js(reviewLayout), 'unified');
    assert.equal(await pressKey('d'), true);
    await wait(`${reviewLayout}==='split'`);
    await wait("window.electronAPI.loadPreferences().then(p=>p.diffLayout==='split')");
    // The split diffs render and change height after the switch, and the reader follows its section meanwhile. Wait
    // for the section to be back; the wait's backstop only catches a reader that never returns, and prints the state.
    await wait(`${readingSection}===${JSON.stringify(sectionBefore ?? null)}`);
    await pressKey('s');
    assert.equal(await js(reviewLayout), 'split', 's chooses split; it does not toggle');
    // The cheatsheet lists the toggle. Layout keys wait while it, or any other modal, is open.
    await pressKey('?');
    await wait(
      "document.querySelector('.shortcut-dialog')?.textContent.includes('Switch between split and unified diff')"
    );
    assert.equal(await pressKey('d'), false);
    assert.equal(await js(reviewLayout), 'split', 'Layout keys do nothing while a modal is open');
    await js(
      "document.querySelector('.shortcut-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('.shortcut-dialog')");
    // Every open view follows the saved layout: Changes opens split, and u switches both back.
    await clickControl(win.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-tree')");
    await wait("document.querySelector('.pr-changes')?.dataset.diffLayout==='split'");
    await js('document.activeElement?.blur()');
    await pressKey('u');
    await wait("document.querySelector('.pr-changes').dataset.diffLayout==='unified'");
    await wait("window.electronAPI.loadPreferences().then(p=>p.diffLayout==='unified')");
    await clickControl(win.webContents, 'explanation');
    await wait(`${reviewLayout}==='unified'`);
    await clickControl(win.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-tree')");
    await js("document.querySelectorAll('.changes-member')[1]?.click()");
    // The tree groups paths by PR. Open the source PR's unique file.
    await wait("window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')==='command-queue.ts')");
    await js("window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')==='command-queue.ts').click()");
    await wait("document.querySelector('.changes-pending-comment')?.textContent.includes('Keep the queue slot')");
    await click('Edit draft');
    await wait("!!document.querySelector('.changes-draft-comment textarea')");
    await js("window.fill('.changes-draft-comment textarea','Release the queue slot even when cancellation throws.')");
    await click('Save draft');
    await clickControl(win.webContents, 'explanation');
    await wait("document.querySelector('.pending-comment-block')?.textContent.includes('cancellation throws')");
    assert.equal(await js("document.querySelectorAll('.stack-review-slot .explanation-submission').length"), 1);
    assert.equal(await js("[...document.querySelectorAll('.stack-review-slot button')].filter(b=>b.textContent.includes('Review PR #')).length"), 1);
    // Feedback in either view targets the same PR, not the stack's first member.
    await js(
      `(async()=>{await window.selectOption('[aria-label="PR for review submission"]',window.savedReview.snapshot.subject.members[1].url);})()`
    );
    await click('Review PR #121 (1)');
    // Not [role=dialog]: Base UI toasts are non-modal dialogs, and the finished build's "Review ready"
    // toast can still be showing.
    await wait("!!document.querySelector('.review-submit-dialog')");
    assert.match(await js<string>("document.querySelector('.review-submit-dialog').textContent"), /cancellation throws/);
    await capture('shared-review');
    if (await js("!!document.querySelector('[role=tooltip]')")) {
      await js(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
      );
      await wait("!document.querySelector('[role=tooltip]')");
    }
    await js(
      "document.querySelector('.review-submit-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('.review-submit-dialog')");
    // Each section pairs its explanation and evidence in one scrolling document.
    assert.equal(await js("document.querySelectorAll('.explanation-section').length"), 3);
    assert.equal(
      await js(
        '!!document.querySelector(\'.review-bottom-nav,[aria-label="Review pane"]\')'
      ),
      false
    );
    assert.equal(await js("document.body.textContent.includes('Mark topic reviewed')"), false);
    await js(`window.selectOption('[aria-label="Explanation section"]','2')`);
    await wait('!!document.querySelector(\'[data-explanation-section="2"] .review-code\')');
    assert.equal(
      await js(
        `(()=>{const row=document.querySelector('[data-explanation-section="2"]');const text=row.querySelector('.explanation-section-text').getBoundingClientRect();const code=row.querySelector('.explanation-section-code').getBoundingClientRect();return code.left>=text.right&&Math.abs(code.top-text.top)<2})()`
      ),
      true
    );
    await js('document.querySelector(\'[data-explanation-section="2"] .review-file-viewed input\').click()');
    await wait("document.querySelector('.explanation-file-progress')?.textContent.startsWith('1/')");
    assert.equal(await js("document.querySelectorAll('.explanation-section').length"), 3);
    await capture('files-viewed');
    // The separator between the prose and the code (components/ExplanationSplit.tsx). The prose fills its column: a
    // share of the reader's width less 88px of gutter, padding and gap (lib/explanation-split.ts), with no 72ch cap.
    const handle = "document.querySelector('.explanation-split-handle')";
    const proseFits = (share: string) =>
      `(()=>{const row=document.querySelector('[data-explanation-section="2"]');const text=row.querySelector('.explanation-section-text').getBoundingClientRect().width;const reader=document.querySelector('.explanation-reader').getBoundingClientRect().width;return Math.abs(text-${share}*(reader-88))<=1})()`;
    const savedShare = "localStorage.getItem('gnosis-explanation-split:v1')";
    const pressSplit = (key: string, shiftKey = false) =>
      js(
        `(()=>{const h=${handle};h.focus();h.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},shiftKey:${shiftKey},bubbles:true,cancelable:true}))})()`
      );
    await wait(`${handle}?.checkVisibility()===true`);
    assert.deepEqual(
      await js(
        `(()=>{const h=${handle};const n=a=>Number(h.getAttribute(a));return [h.getAttribute('role'),h.getAttribute('aria-orientation'),h.tabIndex,n('aria-valuemin')<n('aria-valuenow'),n('aria-valuenow')<n('aria-valuemax')]})()`
      ),
      ['separator', 'vertical', 0, true, true]
    );
    assert.equal(await js(proseFits(String(DEFAULT_TEXT_SHARE))), true, 'The prose fills the default column');
    const section = `document.querySelector('[aria-label="Explanation section"]').value`;
    const before = await js<string>(section);
    await pressSplit('ArrowRight', true);
    // Saved 300 ms after the last key; the columns follow at once.
    await wait(`Number(${savedShare})>${DEFAULT_TEXT_SHARE}`);
    const widened = Number(await js<string>(savedShare));
    await wait(proseFits(String(widened)));
    assert.equal(await js<string>(section), before, 'Arrow keys on the separator do not change section');
    assert.equal(
      await js(
        `(()=>{const row=document.querySelector('[data-explanation-section="2"]');const text=row.querySelector('.explanation-section-text').getBoundingClientRect();const code=row.querySelector('.explanation-section-code').getBoundingClientRect();const h=${handle}.getBoundingClientRect();return text.right<=h.left&&h.right<=code.left&&Number(${handle}.getAttribute('aria-valuenow'))===Math.round(text.width)})()`
      ),
      true,
      'The separator sits in the gap and reports the prose width'
    );
    // Enter, like a double-click, resets the split and forgets the saved share.
    await pressSplit('Enter');
    await wait(`${savedShare}===null&&${proseFits(String(DEFAULT_TEXT_SHARE))}`);
    await pressSplit('ArrowRight', true);
    await wait(`Number(${savedShare})===${widened}`);
    {
      // A drag keeps the width it reached even when the split renders again before the release: here a share saved
      // in another window arrives mid-drag. The release still saves the dragged share.
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
      const mouse = (type: string, { x, y }: { x: number; y: number }, extra = {}) =>
        win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
      const from = await js<{ x: number; y: number; width: number }>(
        `(()=>{const h=${handle};const r=h.getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(r.bottom,innerHeight)-40,width:Number(h.getAttribute('aria-valuenow'))}})()`
      );
      const to = { x: from.x - 120, y: from.y };
      assert.equal(await js(`document.elementFromPoint(${from.x},${from.y})===${handle}`), true);
      // A wheel over the gap scrolls the document: on the separator's grab strip, and beside it.
      const documentTop = "document.querySelector('.explanation-document').scrollTop";
      for (const dx of [0, 5]) {
        const start = await js<number>(documentTop);
        const down = await js<boolean>(
          "(()=>{const d=document.querySelector('.explanation-document');return d.scrollTop+d.clientHeight<d.scrollHeight-200})()"
        );
        await mouse('mouseWheel', { x: from.x + dx, y: from.y }, { button: 'none', deltaX: 0, deltaY: down ? 120 : -120 });
        await wait(`${documentTop}${down ? '>' : '<'}${start}`);
      }
      await mouse('mouseMoved', from, { button: 'none' });
      await mouse('mousePressed', from, { clickCount: 1, buttons: 1 });
      await mouse('mouseMoved', to, { buttons: 1 });
      await wait("document.documentElement.hasAttribute('data-panel-resizing')");
      // The separator reports the width being dragged, before the drag ends.
      await wait(`Number(${handle}.getAttribute('aria-valuenow'))===${from.width - 120}`);
      await js(
        "window.dispatchEvent(new StorageEvent('storage',{key:'gnosis-explanation-split:v1',newValue:'0.65'}))"
      );
      await wait("document.querySelector('.explanation-split').style.getPropertyValue('--explanation-text-share')==='0.65'");
      await mouse('mouseReleased', to, { clickCount: 1 });
      await wait("!document.documentElement.hasAttribute('data-panel-resizing')");
      await wait(`${savedShare}!==null&&Number(${savedShare})<${widened}`);
      const dragged = Number(await js<string>(savedShare));
      await wait(proseFits(String(dragged)));
      assert.ok(
        Math.abs(Number(await js<string>(`${handle}.getAttribute('aria-valuenow')`)) - (from.width - 120)) <= 2,
        'The release saves the dragged width, not the share that arrived mid-drag'
      );
      // Back to the widened split for the checks below.
      await pressSplit('Enter');
      await wait(`${savedShare}===null`);
      await pressSplit('ArrowRight', true);
      await wait(`Number(${savedShare})===${widened}`);
    }
    await capture('split-widened');
    win.setContentSize(640, 800);
    await js(`window.selectOption('[aria-label="Explanation section"]','2')`);
    await wait(
      `(()=>{const row=document.querySelector('[data-explanation-section="2"]');return row.querySelector('.explanation-section-code').getBoundingClientRect().top>=row.querySelector('.explanation-section-text').getBoundingClientRect().bottom})()`
    );
    // Where the columns stack, the separator goes away.
    assert.equal(await js(`${handle}?.checkVisibility()??false`), false);
    await capture('files-viewed-narrow');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    win.setContentSize(1280, 800);
    await js(`window.selectOption('[aria-label="Explanation section"]','3')`);
    await wait('!!document.querySelector(\'[data-explanation-section="3"] .review-code\')');
    await wait("document.querySelector('.explanation-next-section').disabled");
    await js("document.querySelector('.explanation-document').scrollTop=99999");
    await capture('files-viewed-final');
    assert.match(await js<string>("document.querySelector('.explanation-ending').textContent"), /files still unviewed/);
    assert.deepEqual(await js('window.reviewWrites'), []);
    assert.equal(await js('window.starts'), 0);
    // A whole section at once: Section viewed marks every file the section shows, through the files' own marks, so
    // their checkboxes and the toolbar count follow; checking it again takes them back. V does the same and goes on.
    await js(`window.selectOption('[aria-label="Explanation section"]','1')`);
    await wait('!!document.querySelector(\'[data-explanation-section="1"] .review-code .review-file-viewed input\')');
    await waitSettled(win.webContents, 'explanation-navigation');
    const viewedCount = "Number(document.querySelector('.explanation-file-progress').textContent.split('/')[0])";
    const boxes = `[...document.querySelectorAll('[data-explanation-section="1"] .review-file-viewed input')]`;
    const pathsOf = (filter: string) =>
      `new Set(${boxes}.filter(i=>${filter}).map(i=>i.closest('.review-file-group').dataset.filePath)).size`;
    const sectionBox = '[data-explanation-section="1"] .explanation-section-viewed';
    const countBefore = await js<number>(viewedCount);
    const unviewedInSection = await js<number>(pathsOf('!i.checked'));
    const viewedInSection = await js<number>(pathsOf('i.checked'));
    assert.ok(unviewedInSection > 0, 'Section 1 starts with unviewed files');
    assert.equal(await js(`document.querySelector('${sectionBox}').dataset.state`), viewedInSection ? 'some' : 'none');
    await js(`document.querySelector('${sectionBox} input').click()`);
    await wait(
      `${boxes}.every(i=>i.checked)&&${viewedCount}===${countBefore + unviewedInSection}&&document.querySelector('${sectionBox}').dataset.state==='all'&&document.querySelector('${sectionBox} input').checked`
    );
    await capture('section-viewed');
    await js(`document.querySelector('${sectionBox} input').click()`);
    await wait(
      `${boxes}.every(i=>!i.checked)&&${viewedCount}===${countBefore - viewedInSection}&&document.querySelector('${sectionBox}').dataset.state==='none'`
    );
    const countUnmarked = countBefore - viewedInSection;
    const sectionFileCount = unviewedInSection + viewedInSection;
    // V marks the section being read and goes to the next one; Shift+V takes it back and returns, as in Changes.
    const pressDocument = (key: string, shiftKey = false) =>
      js(
        `document.querySelector('.explanation-document').focus();document.querySelector('.explanation-document').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},shiftKey:${shiftKey},bubbles:true,cancelable:true}))`
      );
    await pressDocument('v');
    await wait(
      `${boxes}.every(i=>i.checked)&&${viewedCount}===${countUnmarked + sectionFileCount}&&document.querySelector('[aria-label="Explanation section"]').value==='2'`
    );
    await waitSettled(win.webContents, 'explanation-navigation');
    await pressDocument('V', true);
    await wait(
      `${boxes}.every(i=>!i.checked)&&${viewedCount}===${countUnmarked}&&document.querySelector('[aria-label="Explanation section"]').value==='1'`
    );
    await waitSettled(win.webContents, 'explanation-navigation');
    {
      // V marks the section being read, not the one focus stayed in: focus does not follow a scroll. It works from a
      // focused checkbox too, which keeps focus after a click.
      const sectionValue = `document.querySelector('[aria-label="Explanation section"]').value`;
      const boxes2 = `[...document.querySelectorAll('[data-explanation-section="2"] .review-file-viewed input')]`;
      const sectionBox2 = '[data-explanation-section="2"] .explanation-section-viewed';
      const sectionState2 = `document.querySelector('${sectionBox2}')?.dataset.state`;
      // Every section's files and their Viewed boxes, for a failure message.
      const sectionsDump = () =>
        js<string>(
          "JSON.stringify([...document.querySelectorAll('.explanation-section')].map(s=>({section:s.dataset.explanationSection,state:s.querySelector('.explanation-section-viewed')?.dataset.state,files:[...s.querySelectorAll('.review-file-viewed input')].map(i=>[i.closest('.review-file-group')?.dataset.filePath,i.checked])})))"
        );
      const waitSections = (expression: string) =>
        wait(expression).catch(async (error: unknown) => {
          throw Error(`${error instanceof Error ? error.message : String(error)}\nSections: ${await sectionsDump()}`);
        });
      // Start from section 2 unviewed: an earlier step viewed one of its files. Its Section viewed box goes some → all
      // → none, through the files' own marks.
      await waitSections(`${boxes2}.length>0&&!!${sectionState2}`);
      if ((await js<string>(sectionState2)) === 'some') {
        await js(`document.querySelector('${sectionBox2} input').click()`);
        await waitSections(`${sectionState2}==='all'`);
      }
      if ((await js<string>(sectionState2)) === 'all') {
        await js(`document.querySelector('${sectionBox2} input').click()`);
        await waitSections(`${sectionState2}==='none'&&${boxes2}.every(i=>!i.checked)`);
      }
      const countBeforeKey = await js<number>(viewedCount);
      const unviewed2 = await js<number>(
        `new Set(${boxes2}.filter(i=>!i.checked).map(i=>i.closest('.review-file-group').dataset.filePath)).size`
      );
      assert.ok(unviewed2 > 0, `Section 2 has unviewed files: ${await sectionsDump()}`);
      await js(`document.querySelector('${sectionBox} input').focus({preventScroll:true})`);
      await js(
        `(()=>{const doc=document.querySelector('.explanation-document');const s=document.querySelector('[data-explanation-section="2"]');doc.scrollTop+=s.getBoundingClientRect().top-doc.getBoundingClientRect().top})()`
      );
      await waitSections(`${sectionValue}==='2'`);
      assert.equal(await js(`document.activeElement===document.querySelector('${sectionBox} input')`), true);
      await js(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'v',bubbles:true,cancelable:true}))"
      );
      // Section 2 marked, and on to 3: marking section 1, where focus is, would have gone to 2. (Sections may share
      // files, so section 1's boxes can follow.)
      await waitSections(
        `${sectionState2}==='all'&&${boxes2}.every(i=>i.checked)&&${viewedCount}===${countBeforeKey + unviewed2}&&${sectionValue}==='3'`
      );
      await waitSettled(win.webContents, 'explanation-navigation');
      await pressDocument('V', true);
      await waitSections(
        `${viewedCount}===${countBeforeKey}&&${sectionValue}==='2'&&${sectionState2}==='none'&&${boxes2}.every(i=>!i.checked)`
      );
      await waitSettled(win.webContents, 'explanation-navigation');
    }
    await js(`window.selectOption('[aria-label="Explanation section"]','1')`);
    // A focused picker owns typing and navigation; underlying review shortcuts stay idle.
    for (const key of ['j', 'k', 'ArrowLeft', 'ArrowRight']) {
      const original = await js(`document.querySelector('[aria-label="Explanation section"]').value`);
      await js(
        `(()=>{const trigger=document.querySelector('[aria-label="Explanation section"]');trigger.focus();trigger.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))})()`
      );
      if (key.length === 1) {
        await wait("document.activeElement?.getAttribute('data-slot')==='combobox-input'");
        assert.equal(await js("document.querySelector('[data-slot=combobox-input]').value"), key);
        await js(
          "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
        );
        await wait("!document.querySelector('[data-slot=combobox-content]')");
      }
      assert.equal(await js(`document.querySelector('[aria-label="Explanation section"]').value`), original, key);
    }
    const loads = await js('window.loads');
    const topic = await js('document.querySelector(\'[aria-label="Explanation section"]\').value');
    // Let the explicit smooth jump land before testing an unchanged reading position.
    await waitSettled(win.webContents, 'explanation-navigation');
    const readingPosition = await js<number>("document.querySelector('.explanation-document').scrollTop");
    await clickControl(win.webContents, 'conversation');
    await wait("document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='summary'");
    const header = await js("document.querySelector('.pr-overview-heading h1').textContent");
    // Hidden walkthrough shortcuts must not consume navigation in another tab.
    await clickControl(win.webContents, 'explanation');
    await wait("document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='explanation'");
    assert.equal(await js('document.querySelector(\'[aria-label="Explanation section"]\').value'), topic);
    assert.equal(await js('window.loads'), loads);
    await wait(`Math.abs(document.querySelector('.explanation-document').scrollTop-${readingPosition})<2`);
    await js("document.activeElement.blur();window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',bubbles:true}))");
    assert.equal(await js("document.querySelector('.pr-overview-heading h1').textContent"), header);
    await js(`window.selectOption('[aria-label="Explanation section"]','1')`);
    await capture('desktop');
    win.setContentSize(1920, 900);
    await wait('innerWidth===1920');
    await capture('wide-toolbar');
    assert.equal(await js(`${share}.getAttribute('aria-label')==='Share'&&${shareLabel}&&${share}.textContent.trim()==='Share'`), true, 'Share shows its label at a wide viewport');
    assert.equal(
      await js(`(()=>{
      const toolbar=document.querySelector('.explanation-reading-toolbar');
      const nav=toolbar.querySelector('.explanation-section-navigation').getBoundingClientRect();
      const controls=toolbar.querySelector('.explanation-diff-controls').getBoundingClientRect();
      return Math.abs((nav.top+nav.bottom)/2-(controls.top+controls.bottom)/2)<2;
    })()`),
      true,
      'Navigation and diff controls share a row at desktop width'
    );
    assert.equal(
      await js("document.querySelectorAll('.explanation-reading-toolbar .inline-explanations-toggle').length"),
      1
    );
    assert.equal(await js("document.querySelectorAll('.explanation-section .inline-explanations-toggle').length"), 0);
    win.setContentSize(1280, 800);
    await wait('innerWidth===1280');
    await js("document.documentElement.classList.add('dark')");
    await waitSettled(win.webContents, 'explanation-navigation');
    await capture('dark');
    const topicOne = `document.querySelector('[data-explanation-section="1"]')`;
    const topicTwo = `document.querySelector('[data-explanation-section="2"]')`;
    const continuation = `${topicOne}.querySelector('.topic-narrative > p + p')`;
    const toggleText = `${topicOne}.querySelector('.topic-length')`;
    assert.equal(await js(`${continuation}.checkVisibility()`), true, 'Full text is the default');
    const shorter = `document.querySelector('${controls.shorter}')?.getAttribute('aria-pressed')`;
    await clickControl(win.webContents, 'shorter');
    await wait(`${shorter}==='true' && ${toggleText}?.checkVisibility() && !${continuation}.checkVisibility()`);
    assert.equal(await js(`${topicOne}.querySelector('.topic-narrative > p').checkVisibility()
      && ${topicOne}.querySelector('.review-check-source').checkVisibility()
      && ${topicOne}.querySelector('.review-code').checkVisibility()`), true, 'The opening, review check and diff remain visible');
    assert.equal(await js(`${topicTwo}.querySelector('.topic-length')?.checkVisibility() ?? false`), false,
      'A one-paragraph topic needs no disclosure');
    await waitSettled(win.webContents, 'explanation-scroll');
    await capture('shorter');
    await js(`${toggleText}.click()`);
    await wait(`${continuation}.checkVisibility() && ${toggleText}.getAttribute('aria-expanded')==='true'`);
    await js(`${toggleText}.click()`);
    await wait(`!${continuation}.checkVisibility()`);
    await clickControl(win.webContents, 'shorter');
    await wait(`${shorter}==='false' && ${continuation}.checkVisibility() && !${toggleText}`);

    // Open a different topic from the one at the top. Switching topics keeps each draft local.
    const askTopic = async (topic: string) => {
      await js(`${topic}.querySelector('.topic-ask').click()`);
      await wait(`document.querySelector('.chat-sheet .chat-panel-context')?.textContent.trim()===${topic}.querySelector('h2').textContent.trim()
        && document.activeElement?.matches('.chat-sheet textarea')`);
    };
    await askTopic(topicTwo);
    await js("window.fill('.chat-sheet textarea','How does the batch size change?')");
    await wait("document.querySelector('.chat-sheet textarea').value==='How does the batch size change?'");
    await askTopic(topicOne);
    await wait("document.querySelector('.chat-sheet textarea').value===''");
    await capture('topic-question');
    await askTopic(topicTwo);
    await wait("document.querySelector('.chat-sheet textarea').value==='How does the batch size change?'");
    await js("window.fill('.chat-sheet textarea','')");
    await click('Close chat');
    await wait(`document.activeElement===${topicTwo}.querySelector('.topic-ask') && !document.querySelector('.chat-sheet textarea')`);
    await js(`window.selectOption('[aria-label="Explanation section"]','1')`);
    await waitSettled(win.webContents, 'explanation-navigation');
    // Keep the destination in the tab row and verify the link against the rendered diff, including its shadow root.
    const source = `document.querySelector('[data-explanation-section="1"] .review-check-source')`;
    await wait(`${source}?.checkVisibility() && !!document.querySelector('.stack-review-slot [aria-label="PR for review submission"]')`);
    // Hover and keyboard focus both preview a check. Park the pointer left by the split drag in
    // the title bar so resizing the chat cannot move another linked check under it during blur.
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8, button: 'none' });
    await wait("!!document.querySelector('.app-titlebar:hover')");
    await js(`${source}.focus({preventScroll:true})`);
    await wait("window.deepAll('[data-check-preview]').some(row=>row.dataset.lineNumber==='6')");
    await capture('linked-check');
    // A linked claim keeps its place through a reflow, and focus returns across the diff's shadow boundary.
    // Start near the lower edge so the original offset will not fit after the toolbar wraps.
    await js(`(()=>{
      const doc=document.querySelector('.explanation-document');
      doc.scrollTop+=${source}.getBoundingClientRect().bottom-doc.getBoundingClientRect().bottom+10;
    })()`);
    const citationBottom = await js<number>(`${source}.getBoundingClientRect().bottom-document.querySelector('.explanation-document').getBoundingClientRect().top`);
    const toolbarTop = await js<number>("document.querySelector('.explanation-reading-toolbar').getBoundingClientRect().top");
    await js(installCallLogExpression);
    await js(`${source}.click()`);
    await wait("!!document.querySelector('.reader-return') && window.deepAll('[data-line]').some(row=>row.dataset.lineNumber==='6'&&row.matches(':focus'))");
    assert.equal(await js("document.querySelector('.explanation-reading-toolbar').getBoundingClientRect().top"), toolbarTop,
      'A citation scrolls the reader document without moving the toolbar');
    const linkedFile = await js<string>("window.deepAll('[data-line]').find(row=>row.matches(':focus')).dataset.filePath");
    await capture('reader-code');
    await click('Ask a question');
    await wait("!!document.querySelector('.chat-sheet textarea')");
    win.setContentSize(1060, 720);
    await wait("innerWidth===1060 && document.querySelector('.explanation-document').clientWidth < 798");
    await waitSettled(win.webContents, 'explanation-scroll');
    const lineInView = `(()=>{
      const row=window.deepAll('[data-line]').find(r=>r.dataset.lineNumber==='6'&&r.dataset.filePath===${JSON.stringify(linkedFile)});
      const c=document.querySelector('.explanation-document').getBoundingClientRect();
      const r=row?.getBoundingClientRect();
      return !!r&&r.top>=c.top&&r.bottom<=c.bottom;
    })()`;
    await wait(lineInView);
    assert.ok(citationBottom > await js<number>("document.querySelector('.explanation-document').clientHeight"),
      'Returning at the previous offset would put the citation below the fold');
    await capture('reader-chat');
    assert.equal(await js(lineInView), true, 'Chat leaves the linked line in view after reflow');
    await click('Back to explanation');
    await wait(`document.activeElement===${source} && !document.querySelector('.reader-return')`, `{
      active:document.activeElement?.outerHTML.slice(0,160),readerReturn:!!document.querySelector('.reader-return'),
      chat:!!document.querySelector('.chat-sheet textarea'),section:document.querySelector('[aria-label="Explanation section"]')?.value,
      source:(()=>{const e=${source};return e&&{connected:e.isConnected,visible:e.checkVisibility(),top:Math.round(e.getBoundingClientRect().top)}})(),
      doc:(()=>{const d=document.querySelector('.explanation-document');return d&&{top:Math.round(d.scrollTop),height:d.scrollHeight,client:d.clientHeight}})(),
      calls:${callLogExpression}}`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(`(()=>{const r=${source}.getBoundingClientRect(),c=document.querySelector('.explanation-document').getBoundingClientRect();return r.top>=c.top-1&&r.bottom<=c.bottom+1})()`);
    await click('Close chat');
    await wait("!document.querySelector('.chat-sheet textarea')");
    // Asked from the command palette: the palette hands focus back to the page as it closes, after the chat opened.
    // That is not the reader moving focus on, so the composer still takes it.
    const key = (keyCode: string, modifiers: Electron.KeyboardInputEvent['modifiers'] = []) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    };
    key('k', ['meta']);
    await wait("!!document.querySelector('.global-command-dialog input[role=combobox]') && document.activeElement?.matches('.global-command-dialog input')");
    await js(`(()=>{const e=document.querySelector('.global-command-dialog input[role=combobox]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'Ask about this topic');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await wait("document.querySelector('.global-command-results [cmdk-item][aria-selected=true]')?.textContent.includes('Ask about this topic')");
    key('Return');
    await wait("!document.querySelector('.global-command-dialog') && document.activeElement?.matches('.chat-sheet textarea')", `{
      active:document.activeElement?.outerHTML.slice(0,160),calls:${callLogExpression}}`);
    await click('Close chat');
    await wait("!document.querySelector('.chat-sheet textarea')");
    await waitSettled(win.webContents, 'explanation-scroll');
    await js(`${source}.focus({preventScroll:true})`);
    await wait(`document.activeElement===${source} && window.deepAll('[data-check-preview]').some(row=>row.dataset.lineNumber==='6')`);
    await js(`${source}.blur()`);
    await wait("window.deepAll('[data-check-preview]').length===0");
    win.setContentSize(1600, 900);
    await wait('innerWidth===1600');
    await js(`window.selectOption('[aria-label="Explanation section"]','1')`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await click('Toggle topics');
    await wait("document.querySelectorAll('.reader-topics > button')[1]?.getAttribute('aria-current')==='location'");
    await js("document.querySelectorAll('.reader-topics > button')[2].click()");
    await wait(`document.querySelector('[aria-label="Explanation section"]').value==='2'`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await waitSettled(win.webContents, 'explanation-scroll');
    await wait(`${readingSection}==='2' && document.querySelectorAll('.reader-topics > button')[2].getAttribute('aria-current')==='location'`);
    await capture('reader-topics');
    win.setContentSize(1024, 800);
    await wait("innerWidth===1024 && getComputedStyle(document.querySelector('.reader-topics')).position==='absolute'");
    await capture('reader-topics-compact');
    await js("document.querySelectorAll('.reader-topics > button')[1].click()");
    await wait(`!document.querySelector('.reader-topics') && document.querySelector('[aria-label="Explanation section"]').value==='1'`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await capture('laptop');
    win.setContentSize(640, 800);
    await wait('innerWidth===640');
    await js(`window.selectOption('[aria-label="Explanation section"]','1')`);
    await capture('narrow');
    assert.equal(await js(`(() => {
      const tabs = document.querySelector('.pr-summary-page.is-stack .pr-overview-tabs');
      const active = tabs.querySelector('[data-state=active]').getBoundingClientRect();
      const bounds = tabs.getBoundingClientRect();
      return active.left >= bounds.left && active.right <= bounds.right;
    })()`), true, 'The selected stack tab stays visible after narrowing the reader');
    assert.equal(
      await js(`${share}.checkVisibility()&&${share}.getAttribute('aria-label')==='Share'&&${share}.querySelector('.explanation-share-label')?.checkVisibility()===false`),
      true,
      'Share is icon-only in a narrow reader: its label is there, hidden'
    );
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    win.setContentSize(1280, 800);
    win.webContents.setZoomFactor(2);
    await wait('innerWidth===640');
    await capture('zoomed');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    win.webContents.setZoomFactor(1);
    await wait('innerWidth===1280');
    // New commits never replace the saved walkthrough or silently re-anchor drafts.
    await js(`(async()=>{
      window.queue=structuredClone(await window.electronAPI.workbenchQueue());
      window.reviewHistory=structuredClone(await window.electronAPI.listReviews());
      window.queue.items.find(i=>i.subject.kind==='stack').subject.members[1].headSha='head-1-new';
      Object.assign(window.queue.items.find(i=>i.subject.kind==='stack').subject.members[0], {headSha:'new-head',baseSha:'new-base',baseBranch:'release'});
      window.electronAPI.workbenchQueue=async()=>structuredClone(window.queue);
      window.electronAPI.listReviews=async()=>structuredClone(window.reviewHistory);
      window.electronAPI.startReview=async request=>{
        window.starts++;window.lastStart=request;
        window.reviewHistory.unshift({...window.reviewHistory[0],id:'updated-review',status:'generating',savedAt:new Date().toISOString()});
        return {reviewId:'updated-review'};
      };
    })()`);
    await wait("document.querySelector('.explanation-status')?.textContent.includes('earlier version')");
    // Even without drafts, approval must target the displayed explanation, never newly discovered code.
    await js(
      `(async()=>{await window.selectOption('[aria-label="PR for review submission"]',window.savedReview.snapshot.subject.members[0].url);window.electronAPI.submitReview=async r=>{window.reviewWrites.push(r);throw Error('This PR changed. Open the latest changes before submitting.')}})()`
    );
    await click('Review PR #120');
    await wait("!!document.querySelector('.review-submit-dialog')");
    await js("document.querySelector('input[type=radio][value=APPROVE]').click()");
    await click('Submit review');
    await wait('window.reviewWrites.length===1');
    assert.deepEqual(
      await js(
        `(()=>{const r=window.reviewWrites[0], m=window.savedReview.snapshot.subject.members[0];return {actual:[r.prUrl,r.headSha,r.baseSha,r.baseBranch],expected:[m.url,m.headSha,m.baseSha,m.baseBranch],event:r.event,comments:r.comments}})()`
      ),
      await js(
        `(()=>{const m=window.savedReview.snapshot.subject.members[0], revision=[m.url,m.headSha,m.baseSha,m.baseBranch];return {actual:revision,expected:revision,event:'APPROVE',comments:[]}})()`
      )
    );
    await wait("document.querySelector('.review-submit-dialog')?.textContent.includes('This PR changed')");
    if (await js("!!document.querySelector('[role=tooltip]')")) {
      await js(
        "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
      );
      await wait("!document.querySelector('[role=tooltip]')");
    }
    await js(
      "document.querySelector('.review-submit-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('.review-submit-dialog')");
    await js(
      `(async()=>{await window.selectOption('[aria-label="PR for review submission"]',window.savedReview.snapshot.subject.members[1].url);})()`
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('button')].filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.includes('Review PR #121')).disabled"
      ),
      false,
      'Drafts still belong to the displayed revision'
    );
    await click('Update explanation');
    // Regenerating still opens the setup dialog.
    await wait("!!document.querySelector('.explanation-setup-dialog .explanation-setup-footer')");
    await js("[...document.querySelectorAll('.explanation-setup-dialog button')].find(b=>b.textContent.trim()==='Generate explanation').click()");
    await wait("!document.querySelector('.explanation-setup-dialog')");
    await wait("document.querySelector('.explanation-status')?.textContent.includes('Generating explanation')");
    assert.equal(await js("!!document.querySelector('.review-narrative')"), true);
    await js("window.reviewHistory[0].status='failed'");
    await wait("document.querySelector('.explanation-status')?.textContent.includes('stopped before it finished. Your saved version is still available')");
    await capture('failed-update');
    await click('Retry generation');
    // Regenerating still opens the setup dialog.
    await wait("!!document.querySelector('.explanation-setup-dialog .explanation-setup-footer')");
    await js("[...document.querySelectorAll('.explanation-setup-dialog button')].find(b=>b.textContent.trim()==='Generate explanation').click()");
    await wait("!document.querySelector('.explanation-setup-dialog')");
    await wait("document.querySelector('.explanation-status')?.textContent.includes('Generating explanation')");
    await js(
      `window.nextReview=structuredClone(window.savedReview);window.nextReview.reviewId='updated-review';window.nextReview.summary='Updated explanation includes cancellation changes.';window.nextReview.snapshot.subject=window.queue.items.find(i=>i.subject.kind==='stack').subject;window.nextReview.snapshot.fingerprint=JSON.stringify({members:window.nextReview.snapshot.subject.members.map(m=>[m.url,m.baseRepo,m.baseBranch,m.baseSha,m.headRepo,m.headBranch,m.headSha,m.title,m.description,m.state,m.merged]),edges:window.nextReview.snapshot.subject.edges});window.reviewHistory[0]={...window.reviewHistory[0],status:'completed',snapshot:window.nextReview.snapshot};window.electronAPI.loadReview=async id=>{window.loads++;return id==='updated-review'?window.nextReview:window.savedReview};void 0;`
    );
    await wait("document.querySelector('.explanation-status')?.textContent.includes('Updated explanation ready')");
    const priorTopic = await js('document.querySelector(\'[aria-label="Explanation section"]\').value');
    await capture('update-ready');
    await click('Open updated explanation');
    await wait("!document.querySelector('.explanation-status')");
    await js(
      `(async()=>{await window.selectOption('[aria-label="PR for review submission"]',window.savedReview.snapshot.subject.members[1].url);})()`
    );
    await wait("document.querySelector('.changes-notice')?.textContent.includes('earlier version')");
    assert.equal(
      await js(
        "[...document.querySelectorAll('button')].filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.includes('Review PR #121')).disabled"
      ),
      true,
      'Old drafts block submission after explicitly opening the new revision'
    );
    assert.equal(await js(`document.querySelector('[aria-label="Explanation section"]').value`), priorTopic);
    await clickControl(win.webContents, 'queue');
    // Notification destinations also work for historical PRs outside the queue.
    await js(
      `window.archived=structuredClone(window.savedReview);window.archived.reviewId='archived-review';window.archived.prUrl='https://github.com/klang/engine/pull/999';window.archived.prTitle='Archived standalone explanation';window.archived.snapshot.subject={...window.archived.snapshot.subject,id:window.archived.prUrl,kind:'pr',title:window.archived.prTitle,members:[{...window.archived.snapshot.subject.members[0],url:window.archived.prUrl,number:999,merged:true,state:'closed'}],edges:[]};window.electronAPI.loadReview=async id=>id==='archived-review'?window.archived:window.nextReview;window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'review',reviewId:'archived-review'}}));`
    );
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent==='Archived standalone explanation'");
    assert.equal(
      await js("document.querySelector('.pr-overview-tabs [data-state=active]').textContent"),
      'Explanation'
    );
    assert.match(await js<string>("document.querySelector('.pr-summary-context').textContent"), /Merged/);
    await capture('historical');
    await js(
      "document.activeElement.blur();window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!!document.querySelector('.queue-list')");
    // Empty generated explanations retain their overview and offer direct recovery.
    await js(`window.emptyReview=structuredClone(window.archived);window.emptyReview.reviewId='empty-review';window.emptyReview.slides=[];
      window.electronAPI.loadReview=async()=>window.emptyReview;
      window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'review',reviewId:'empty-review'}}));void 0;`);
    await wait("!!document.querySelector('.explanation-no-topics')");
    assert.equal(await js("[...document.querySelectorAll('h1')].filter(h=>h.checkVisibility()).length"), 1);
    assert.match(await js<string>("document.querySelector('.explanation-no-topics').textContent"), /Generate again/);
    assert.equal(await js("document.querySelectorAll('.explanation-no-topics .reading-prose').length"), 1);
    win.setContentSize(640, 800);
    await wait('innerWidth===640');
    await capture('no-topics-narrow');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    await click('Open Changes');
    await wait("document.querySelector('.pr-overview-tabs [data-state=active]')?.dataset.prTab==='changes'");
    // The split is kept on this computer for every PR: after a reload, another PR's explanation opens with it.
    win.setContentSize(1280, 800);
    // keep-progress: without it the fixture clears localStorage on load, and with it the saved split.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&keep-progress`);
    await waitForWorkbenchQueue(win.webContents);
    await wait(`Number(${savedShare})===${widened}`).catch(async (error: unknown) => {
      const share = await js(
        `(()=>{const split=document.querySelector('.explanation-split');const h=document.querySelector('.explanation-split-handle');return {saved:${savedShare},css:split?getComputedStyle(split).getPropertyValue('--explanation-text-share'):null,inline:split?.style.getPropertyValue('--explanation-text-share')??null,valueNow:h?.getAttribute('aria-valuenow')??null}})()`
      );
      throw Error(
        `${error instanceof Error ? error.message : String(error)}\nExpected the saved share ${widened}; split: ${JSON.stringify(share)}`
      );
    });
    // Another explanation, opened the same way wherever the reload lands: the fixture's saved review, from Saved
    // reviews. (The queue's explanations above were mocks of the first page, gone after a reload.)
    const pageState = () =>
      js<string>(
        "JSON.stringify({tab:document.querySelector('.pr-overview-tabs [data-state=active]')?.textContent,title:document.querySelector('h1')?.textContent,sidebar:document.querySelector('.workbench-sidebar [aria-current=page]')?.textContent,savedRows:document.querySelectorAll('.saved-row').length,sections:document.querySelectorAll('.explanation-section').length,buttons:[...document.querySelectorAll('button')].filter(b=>b.checkVisibility()).map(b=>b.textContent.trim()||b.getAttribute('aria-label')).filter(Boolean).slice(0,60)})"
      );
    const waitPage = (expression: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw Error(`${error instanceof Error ? error.message : String(error)}\nAfter the reload: ${await pageState()}`);
      });
    await waitPage(
      "[...document.querySelectorAll('.workbench-sidebar button')].some(b=>b.textContent.startsWith('Saved reviews'))"
    );
    await js(
      "[...document.querySelectorAll('.workbench-sidebar button')].find(b=>b.textContent.startsWith('Saved reviews')).click()"
    );
    await waitPage("!!document.querySelector('.saved-row .queue-row-main')");
    await js("document.querySelector('.saved-row .queue-row-main').click()");
    await waitPage("!!document.querySelector('.saved-preview footer button')");
    await js("document.querySelector('.saved-preview footer button').click()");
    await waitPage("!!document.querySelector('.explanation-section[data-has-code] .explanation-section-text')");
    await waitPage(
      `(()=>{const text=document.querySelector('.explanation-section[data-has-code] .explanation-section-text')?.getBoundingClientRect().width;const reader=document.querySelector('.explanation-reader')?.getBoundingClientRect().width;return !!text&&Math.abs(text-${widened}*(reader-88))<=1})()`
    );
    // The Brief (lib/explanation-brief.ts) is section 0 when a valid one is saved, in place of the Change overview: the
    // headline and lede across both columns, its parts beside the outline, the diagrams under both. Each idea's "§ N"
    // goes to its section in the page.
    const openSavedExplanation = async (query: string) => {
      await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&keep-progress&${query}`);
      await waitPage("[...document.querySelectorAll('.workbench-sidebar button')].some(b=>b.textContent.startsWith('Saved reviews'))");
      await js("[...document.querySelectorAll('.workbench-sidebar button')].find(b=>b.textContent.startsWith('Saved reviews')).click()");
      await waitPage("!!document.querySelector('.saved-row .queue-row-main')");
      await js("document.querySelector('.saved-row .queue-row-main').click()");
      await waitPage("!!document.querySelector('.saved-preview footer button')");
      await js("document.querySelector('.saved-preview footer button').click()");
      await waitPage("!!document.querySelector('.explanation-reader .explanation-reading-toolbar')");
    };
    const briefState = () =>
      js<string>(
        "JSON.stringify({intro:document.querySelector('[data-explanation-section=\"0\"]')?.outerHTML.slice(0,600),picker:document.querySelector('[aria-label=\"Explanation section\"]')?.title,offer:document.querySelector('[data-brief-offer]')?.textContent,calls:window.__writeBrief,top:[...document.querySelectorAll('[data-explanation-section]')].map(s=>s.dataset.explanationSection+':'+Math.round(s.getBoundingClientRect().top-document.querySelector('.explanation-document').getBoundingClientRect().top))})"
      );
    const waitBrief = (expression: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw Error(`${error instanceof Error ? error.message : String(error)}\nBrief state: ${await briefState()}`);
      });
    const intro = "document.querySelector('[data-explanation-section=\"0\"]')";
    // The picker's label for section 0: go there with the picker (a saved place may have opened another section).
    const pickerAtStart = async (label: string) => {
      await js(`window.selectOption('[aria-label="Explanation section"]','0')`);
      await waitSettled(win.webContents, 'explanation-navigation');
      await waitBrief(`document.querySelector('[aria-label="Explanation section"]').title===${JSON.stringify(label)}`);
    };
    await openSavedExplanation('brief');
    await waitBrief(`!!${intro}?.querySelector('[data-explanation-brief]')`);
    assert.equal(await js(`${intro}.hasAttribute('data-brief')`), true);
    assert.equal(await js(`[...${intro}.querySelectorAll('h2')].map(h=>h.textContent).join('|')`), 'Commands now wait for a free queue slot before they run', 'the headline is the heading; no Change overview');
    assert.deepEqual(await js(`[...${intro}.querySelectorAll('.explanation-brief-part > h3, .explanation-brief-takeaways > h3')].map(h=>h.textContent)`), ['What changed', 'Why', 'What it means', 'Key takeaways']);
    assert.equal(await js(`${intro}.querySelectorAll('.explanation-brief-ideas > li').length`), 2);
    assert.equal(await js(`${intro}.querySelectorAll('.explanation-brief-takeaways li').length`), 3);
    assert.match(await js<string>(`${intro}.querySelector('.explanation-brief-lede').textContent`), /waits for a free slot/);
    // The 60–100-word overview is not shown when there is a Brief.
    assert.equal(await js(`${intro}.textContent.includes(${JSON.stringify('Change overview')})`), false);
    // The picker names section 0 for what it shows.
    await pickerAtStart('Brief');
    // Layout: the headline and lede span both columns; the outline sits beside the parts, on the first screen, with
    // Key takeaways after it; the headline is the largest text in section 0.
    const layout = await js<{ header: number; text: number; section: number; asideLeft: number; textRight: number; outlineTop: number; outlineInView: boolean; takeawaysBelow: boolean; headline: number; largest: number; lede: number }>(
      `(()=>{const s=${intro};const r=(q)=>s.querySelector(q).getBoundingClientRect();const doc=document.querySelector('.explanation-document').getBoundingClientRect();const outline=r('.explanation-outline');const size=(e)=>parseFloat(getComputedStyle(e).fontSize);return {header:r('.explanation-brief-header').width,text:r('.explanation-brief-body').width,section:s.getBoundingClientRect().width,asideLeft:r('.explanation-overview-aside').left,textRight:r('.explanation-brief-body').right,outlineTop:outline.top-doc.top,outlineInView:outline.top<doc.bottom&&outline.top>=doc.top,takeawaysBelow:r('.explanation-brief-takeaways').top>=outline.bottom,headline:size(s.querySelector('.explanation-brief-headline')),largest:Math.max(...[...s.querySelectorAll('*')].filter(e=>e.childElementCount===0&&e.textContent.trim()&&!e.closest('.explanation-brief-headline')).map(size)),lede:r('.explanation-brief-lede').width}})()`
    );
    assert.ok(layout.header > layout.text + 100, `the header spans both columns: ${JSON.stringify(layout)}`);
    assert.ok(layout.asideLeft >= layout.textRight, `the outline is beside the parts: ${JSON.stringify(layout)}`);
    assert.ok(layout.outlineInView, `the outline is on the first screen: ${JSON.stringify(layout)}`);
    assert.ok(layout.takeawaysBelow, 'Key takeaways follow the outline');
    assert.ok(layout.headline > layout.largest, `the headline is the largest text: ${JSON.stringify(layout)}`);
    assert.ok(layout.lede < layout.header, 'the lede keeps its reading width');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    await capture('brief');
    await js("document.documentElement.classList.add('dark')");
    await capture('brief-dark');
    await js("document.documentElement.classList.remove('dark')");
    // "§ 2": section 2, in the same page, with its heading focused.
    assert.equal(await js(`${intro}.querySelector('.explanation-brief-section-link[data-brief-section="2"]').textContent`), '§ 2');
    await js(`${intro}.querySelector('.explanation-brief-section-link[data-brief-section="2"]').click()`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await waitBrief("(()=>{const d=document.querySelector('.explanation-document');const s=d.querySelector('[data-explanation-section=\"2\"]');const top=s.getBoundingClientRect().top-d.getBoundingClientRect().top;return Math.abs(top)<=2||(top>0&&d.scrollTop>=d.scrollHeight-d.clientHeight-1)})()");
    await waitBrief("document.querySelector('[aria-label=\"Explanation section\"]').value==='2'");
    await waitBrief("document.activeElement?.closest('[data-explanation-section]')?.dataset.explanationSection==='2'");
    // An older explanation, with no Brief: the Change overview, and a quiet Write Brief line under it. Write Brief runs
    // the Brief pass on the saved explanation; once it is saved, section 0 is the Brief. `brief-older`: no `briefAt`
    // reaches the reader, as for an older version, so the Brief shows because the reader loads it again itself.
    await openSavedExplanation('brief-older');
    await waitBrief("!!document.querySelector('[data-brief-offer=missing]')");
    assert.equal(await js(`${intro}.querySelector('h2').textContent`), 'Change overview');
    await pickerAtStart('Change overview');
    assert.equal(await js("!!document.querySelector('[data-write-brief]')"), true);
    assert.equal(await js(`!!${intro}.querySelector('.explanation-introduction-text > .reading-prose + .explanation-brief-offer')`), true, 'under the summary');
    await capture('brief-offer');
    await js("document.querySelector('[data-write-brief]').click()");
    await waitBrief("window.__writeBrief?.length===1 && document.querySelector('[data-write-brief]').disabled && document.querySelector('[data-write-brief]').textContent.includes('Writing Brief')");
    await js('window.__finishBrief()');
    await waitBrief(`!!${intro}?.querySelector('[data-explanation-brief]') && !document.querySelector('[data-brief-offer]')`);
    await pickerAtStart('Brief');
    // A Brief that failed: the reason, and Write Brief.
    await openSavedExplanation('brief=unavailable');
    await waitBrief("!!document.querySelector('[data-brief-offer=failed]')");
    assert.match(await js<string>("document.querySelector('.explanation-brief-offer-text').textContent"), /812 words/, 'the reason');
    assert.equal(await js("!!document.querySelector('[data-write-brief]')"), true);
    await capture('brief-failed');
    await js("document.documentElement.classList.add('dark')");
    await capture('brief-failed-dark');
    await js("document.documentElement.classList.remove('dark')");
    // "Write a Brief" off: the Change overview alone.
    await openSavedExplanation('brief=unavailable&brief-setting=off');
    await waitBrief(`${intro}?.querySelector('h2')?.textContent==='Change overview'`);
    assert.equal(await js("!!document.querySelector('[data-brief-offer], [data-write-brief]')"), false, 'no Write Brief with the setting off');
    // One section: no Brief and no offer, even with one saved.
    await openSavedExplanation('brief=single');
    await waitBrief("!!document.querySelector('.explanation-section')");
    assert.equal(await js("!!document.querySelector('[data-explanation-brief], [data-brief-offer]')"), false);
    // "Can't tell" (lib/explanation-cant-tell.ts): with no items (the plain `brief` fixture), no line anywhere; with
    // `cant-tell`, the Brief lists the research timeout after What it means. Each caveat shows once in section 0: the
    // open question only in Open points, the removed claims only in the verification line, which names section 2 and
    // leaves the timeout to the item. No section has a line of its own.
    const sectionText = (section: number) => `document.querySelector('[data-explanation-section="${section}"] .slide-prose')`;
    await openSavedExplanation('brief');
    await waitBrief(`!!${intro}?.querySelector('[data-explanation-brief]') && !!${sectionText(2)}`);
    assert.equal(await js("!!document.querySelector('[data-cant-tell]')"), false, 'no items: no line');
    await openSavedExplanation('brief&cant-tell');
    await waitBrief(`!!${intro}?.querySelector('[data-cant-tell=brief]') && !!${intro}.querySelector('.explanation-verification') && !!${sectionText(2)}`);
    assert.deepEqual(
      await js(`[...${intro}.querySelectorAll('.explanation-brief-part > h3')].map(h=>h.textContent)`),
      ['What changed', 'Why', 'What it means', "What this can't tell you"]
    );
    const briefItems = await js<string[]>(`[...${intro}.querySelectorAll('[data-cant-tell=brief] li')].map(li=>li.textContent)`);
    assert.equal(briefItems.length, 1, JSON.stringify(briefItems));
    assert.match(briefItems[0], /^Research ran out of time/, 'the research timeout');
    assert.equal(
      await js<number>(`${intro}.textContent.split('old queue limit').length - 1`),
      1,
      'the open question shows once, in Open points'
    );
    assert.equal(await js(`!!${intro}.querySelector('.explanation-open-points')?.textContent.includes('old queue limit')`), true);
    const note = await js<string>(`${intro}.querySelector('.explanation-verification').textContent`);
    assert.match(note, /2 claims removed/, 'the removals are in the verification line');
    assert.match(note, /\(from “/, 'naming where');
    assert.doesNotMatch(note, /Research/, 'the timeout is said by its item only');
    assert.equal(await js("!!document.querySelector('[data-cant-tell=section]')"), false, 'removals are not unknowns');
    await js(`${intro}.querySelector('[data-cant-tell=brief]').scrollIntoView({block:'center'})`);
    await capture('cant-tell-brief');
    await js("document.documentElement.classList.add('dark')");
    await capture('cant-tell-brief-dark');
    await js("document.documentElement.classList.remove('dark')");
    // Removals but no unknowns: no "Can't tell" at all, the removals still in the verification line.
    await openSavedExplanation('brief&cant-tell=removals');
    await waitBrief(`!!${intro}?.querySelector('[data-explanation-brief]') && !!${intro}.querySelector('.explanation-verification') && !!${sectionText(2)}`);
    assert.equal(await js("!!document.querySelector('[data-cant-tell]')"), false, "removals only: no Can't tell");
    assert.match(await js<string>(`${intro}.querySelector('.explanation-verification').textContent`), /2 claims removed/);
    // No Brief: the explanation's items show in the Change overview instead, so they never vanish.
    await openSavedExplanation('cant-tell');
    await waitBrief(`${intro}?.querySelector('h2')?.textContent==='Change overview' && !!${intro}.querySelector('[data-cant-tell=overview]')`);
    assert.equal(await js(`${intro}.querySelector('[data-cant-tell=overview] h3').textContent`), "What this can't tell you");
    assert.match(await js<string>(`${intro}.querySelector('[data-cant-tell=overview]').textContent`), /Research ran out of time/);
    await js(`${intro}.querySelector('[data-cant-tell=overview]').scrollIntoView({block:'center'})`);
    await capture('cant-tell-overview');
    // Code-class tags (lib/hunk-tags.ts), with `hunk-tags`: the first two sections' first hunks are Concurrency. Each
    // shows its chip first in its hunk header, with the meaning and source on hover; the count line under the section
    // list counts them, and its name goes to the first, then the next.
    // Without keep-progress: no file is Viewed, so every block shows its hunks.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&hunk-tags`);
    await waitPage("[...document.querySelectorAll('.workbench-sidebar button')].some(b=>b.textContent.startsWith('Saved reviews'))");
    await js("[...document.querySelectorAll('.workbench-sidebar button')].find(b=>b.textContent.startsWith('Saved reviews')).click()");
    await waitPage("!!document.querySelector('.saved-row .queue-row-main')");
    await js("document.querySelector('.saved-row .queue-row-main').click()");
    await waitPage("!!document.querySelector('.saved-preview footer button')");
    await js("document.querySelector('.saved-preview footer button').click()");
    await waitPage("!!document.querySelector('.explanation-reader .explanation-reading-toolbar')");
    const tagState = () =>
      js<string>(
        "JSON.stringify({line:document.querySelector('.look-closely-line')?.textContent,chips:[...document.querySelectorAll('.hunk-tag')].map(c=>c.closest('[data-explanation-section]')?.dataset.explanationSection+':'+c.dataset.hunkTag+':'+c.dataset.hunkTagAt+':'+Math.round(c.getBoundingClientRect().top)),doc:document.querySelector('.explanation-document')?.getBoundingClientRect().toJSON(),scroll:document.querySelector('.explanation-document')?.scrollTop})"
      );
    const waitTags = (expression: string) =>
      wait(expression).catch(async (error: unknown) => {
        throw Error(`${error instanceof Error ? error.message : String(error)}\nTag state: ${await tagState()}`);
      });
    // One Concurrency button, counting two hunks.
    await waitTags(
      "JSON.stringify([...document.querySelectorAll('.explanation-outline .look-closely-line [data-look-tag]')].map(b=>[b.dataset.lookTag,parseInt(b.textContent,10)]))==='[[\"concurrency\",2]]'"
    );
    const chip = (section: number) => `document.querySelector('[data-explanation-section="${section}"] .diff-gap[data-hunk-header] .hunk-tag[data-hunk-tag=concurrency]')`;
    await waitTags(`!!${chip(1)} && !!${chip(2)}`);
    assert.match(await js<string>(`${chip(1)}.title`), /^Concurrency: .*\n.*explanation/s, 'the hover names the meaning and the source');
    assert.equal(await js(`${chip(1)}.textContent`), 'Concurrency', 'the word always shows');
    assert.equal(await js(`${chip(1)}.closest('.diff-gap').querySelector('.diff-gap-tag')===${chip(1)}.parentElement`), true);
    const chipInView = (section: number) =>
      `(()=>{const c=${chip(section)};const d=document.querySelector('.explanation-document').getBoundingClientRect();const r=c.getBoundingClientRect();return r.top>=d.top&&r.bottom<=d.bottom})()`;
    // Keyboard and screen readers reach the chip's meaning too: it is in the tab order and describes itself.
    assert.equal(await js(`${chip(1)}.tabIndex`), 0);
    assert.match(await js<string>(`document.getElementById(${chip(1)}.getAttribute('aria-describedby'))?.textContent ?? ''`), /^Concurrency: /);
    const position = "document.querySelector('.look-closely-line [data-look-position]')";
    assert.equal(await js(`${position}.getAttribute('role')`), 'status');
    await js("document.querySelector('.look-closely-line button[data-look-tag=concurrency]').click()");
    await waitSettled(win.webContents, 'explanation-navigation');
    await waitTags(chipInView(1));
    // The line says which of the tag's hunks the jump went to.
    assert.match(await js<string>(`${position}.textContent`), /Concurrency 1 of 2/);
    await js("document.querySelector('.look-closely-line button[data-look-tag=concurrency]').click()");
    await waitSettled(win.webContents, 'explanation-navigation');
    await waitTags(chipInView(2));
    assert.match(await js<string>(`${position}.textContent`), /Concurrency 2 of 2/);
    await capture('hunk-tags');
    await js("document.documentElement.classList.add('dark')");
    await capture('hunk-tags-dark');
    await js("document.documentElement.classList.remove('dark')");
    // An automatic update after a push keeps the sections whose code did not change (lib/explanation-reuse.ts): the
    // section the reader was at is found again by its stable id after it moves from 2 to 3, its text is as it was, and
    // its Viewed state stays.
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&reuse-update`);
    await wait("!!document.querySelector('.queue-row-main')");
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]','2')`);
    await waitSettled(win.webContents, 'explanation-navigation');
    const sectionTitle = `document.querySelector('[aria-label="Explanation section"]').title`;
    const proseOf = (n: number) =>
      `[...document.querySelectorAll('[data-explanation-section="${n}"] .explanation-section-text .slide-prose')].map(p=>p.textContent).join('|')`;
    const viewedOf = (n: number) => `document.querySelector('[data-explanation-section="${n}"] .explanation-section-viewed')?.dataset.state`;
    const keptTitle = await js<string>(sectionTitle);
    await wait(`${proseOf(2)}.length>0`);
    const keptProse = await js<string>(proseOf(2));
    await wait(`!!document.querySelector('[data-explanation-section="2"] .explanation-section-viewed input')`);
    if ((await js(viewedOf(2))) !== 'all')
      await js(`document.querySelector('[data-explanation-section="2"] .explanation-section-viewed input').click()`);
    await wait(`${viewedOf(2)}==='all'`);
    await js('window.fixtureReuseUpdate()');
    // The update is announced with what it wrote again (lib/since-read.ts `sectionsRewritten`).
    await wait("[...document.querySelectorAll('.explanation-status')].some(s=>/\\b2 sections rewritten\\b/.test(s.textContent))");
    await click('Open updated explanation');
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(`${sectionTitle}===${JSON.stringify(keptTitle)}&&${proseOf(3)}.length>0`);
    const titleOf3 = `document.querySelector('[data-explanation-section="3"] .explanation-section-text h2')?.textContent`;
    assert.equal(await js(titleOf3), keptTitle, 'the kept section is now third');
    assert.equal(await js<string>(proseOf(3)), keptProse, 'a kept section’s text is unchanged');
    assert.equal(await js("!!document.querySelector('.explanation-moved-notice')"), false, 'no notice: the section was kept');
    await wait(`!!document.querySelector('[data-explanation-section="3"] .explanation-section-viewed')`);
    assert.equal(await js(viewedOf(3)), 'all', 'the kept section stays viewed');
    // "Since you read" (lib/since-read.ts): the reader opened the first version, so the update says what changed since.
    // The section after the first is new, the last rewritten; the kept ones have no badge; the fourth is gone.
    const strip = "document.querySelector('[data-since-read]')";
    await wait(`!!${strip}`);
    const badges = (rows: string) =>
      `[...document.querySelectorAll(${JSON.stringify(rows)})].map(row=>row.querySelector('[data-since-read-badge]')?.dataset.sinceReadBadge??'')`;
    assert.deepEqual(await js(badges('.explanation-document > .explanation-section .explanation-section-text h2.slide-title')), ['', 'new', '', 'rewritten'], 'section headings');
    assert.deepEqual(await js(badges('.explanation-outline li')), ['', 'new', '', 'rewritten'], 'outline rows');
    assert.deepEqual(await js(badges('[data-brief-idea]')), ['', 'new', 'rewritten'], 'the Brief’s What changed');
    assert.ok(await js<boolean>(`!!${strip}.closest('.explanation-reader') && !${strip}.closest('.explanation-document')`), 'updates stay outside the scrolling document');
    const summary = await js<string>(`${strip}.querySelector('.since-read-summary').textContent`);
    assert.deepEqual(summary.match(/\d+ \w+/g), ['1 new', '1 rewritten', '2 unchanged', '1 removed']);
    const nextUnread = `${strip}.querySelector('[data-since-read-next]')`;
    assert.equal(await js(`${nextUnread}.dataset.sinceReadNext`), '4', 'the next unread change follows the restored third topic');
    await js(`${nextUnread}.click()`);
    await waitSettled(win.webContents, 'explanation-navigation');
    await wait(`${section}==='4' && ${nextUnread}.dataset.sinceReadNext==='2'`);
    await js(`${strip}.querySelector('.since-read-summary').click()`);
    const menu = "document.querySelector('.since-read-menu')";
    await wait(`!!${menu}`);
    const removed = await js<string>(`${menu}.querySelector('[data-since-read-removed]')?.textContent ?? ''`);
    assert.match(removed, /^1 section removed/);
    assert.ok(removed.includes('Log queue depth'), removed);
    await js(`${menu}.querySelector('[data-since-read-topic="2"]').click()`);
    await wait(`!${menu} && ${section}==='2'`);
    await waitSettled(win.webContents, 'explanation-navigation');
    // Show only changes: the unchanged sections keep only their headings.
    const collapsed = "[...document.querySelectorAll('.explanation-document > .explanation-section')].map(s=>s.hasAttribute('data-collapsed'))";
    await js(`${strip}.querySelector('[data-since-read-only]').click()`);
    await wait(`${collapsed}.join()==='true,false,true,false'`);
    assert.equal(await js(`${strip}.querySelector('[data-since-read-only]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await js("document.querySelector('[data-explanation-section=\"1\"] .slide-prose')"), null, 'a collapsed section shows no text');
    // The strip is a labelled region whose live part holds only text: the toggle is outside it.
    assert.equal(await js(`${strip}.getAttribute('role')`), null);
    assert.equal(await js(`!!${strip}.querySelector('[role=status] button')`), false);
    assert.equal(await js(`!!${strip}.querySelector('[role=status]')`), true);
    // A folded heading is a disclosure: it opens that section alone, and Hide folds it again, focus staying on the control.
    const foldOf = (n: number) => `document.querySelector('[data-explanation-section="${n}"] [data-since-read-fold]')`;
    assert.equal(await js(`${foldOf(3)}.getAttribute('aria-expanded')`), 'false');
    assert.equal(await js(`${foldOf(3)}.closest('h2')?.textContent`), keptTitle, 'the heading keeps its title');
    await js(`${foldOf(3)}.click()`);
    await wait(`${collapsed}.join()==='true,false,false,false' && !!document.querySelector('[data-explanation-section="3"] .slide-prose')`);
    await wait(`document.activeElement===${foldOf(3)}`);
    assert.equal(await js(`${foldOf(3)}.getAttribute('aria-expanded')`), 'true');
    await js(`${foldOf(3)}.click()`);
    await wait(`${collapsed}.join()==='true,false,true,false' && document.activeElement===${foldOf(3)}`);
    assert.equal(await js(`${foldOf(3)}.getAttribute('aria-expanded')`), 'false');
    // Viewing the new and the rewritten sections reads them all. Show only changes holds until the reader turns it off,
    // and the strip goes with it.
    for (const n of [2, 4]) {
      await wait(`!!document.querySelector('[data-explanation-section="${n}"] .explanation-section-viewed input')`);
      await js(`document.querySelector('[data-explanation-section="${n}"] .explanation-section-viewed input').click()`);
      await wait(`${viewedOf(n)}==='all'`);
    }
    assert.ok(await js<boolean>(`!!${strip}`), 'the strip stays while Show only changes is on');
    assert.equal(await js(`${collapsed}.join()`), 'true,false,true,false', 'the collapse holds while Show only changes is on');
    await wait(`!${nextUnread}`);
    await js(`${strip}.querySelector('[data-since-read-only]').click()`);
    await wait(`!${strip}&&${collapsed}.every(c=>!c)`);
    assert.deepEqual(await js(badges('.explanation-outline li')), ['', 'new', '', 'rewritten'], 'the badges stay once viewed');
    console.log('Explanation tab browser checks passed');
  } catch (e) {
    console.error(e);
    console.log(
      await js(
        "JSON.stringify({focus:document.activeElement?.outerHTML.slice(0,800),scroll:document.querySelector('.explanation-document')?.scrollTop,popup:document.querySelector('[data-slot=combobox-content]')?.outerHTML})"
      )
    );
    await capture('failure');
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

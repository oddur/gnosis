import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitForWorkbenchQueue, screenshotsEnabled } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
app.disableHardwareAcceleration();
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    useContentSize: true,
    webPreferences: { backgroundThrottling: false },
  });
  const rendererErrors: string[] = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error') rendererErrors.push(message);
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = async (code: string, timeout = 10_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await js(code)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error(
      'Timed out: ' +
        code +
        '\nRenderer errors: ' +
        rendererErrors.join('\n') +
        '\nScreen: ' +
        (await js<string>('document.body.innerText.slice(0, 4000)'))
    );
  };
  const click = (label: string) =>
    js(
      `(()=>{const b=[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Missing button '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  /** Resizes the content and waits until the page has the size the window got (a small screen may clamp it). */
  const resize = async (width: number, height: number) => {
    win.setContentSize(width, height);
    const [contentWidth, contentHeight] = win.getContentSize();
    await wait(`innerWidth===${contentWidth} && innerHeight===${contentHeight}`);
  };
  // A shot waits for fonts and for finite animations (a panel opening, a fade) to finish; spinners loop forever.
  const capture = async (name: string) => {
    await wait(
      "document.fonts.status==='loaded' && document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getComputedTiming().endTime===Infinity)"
    );
    const dir = path.resolve('.impeccable/review/pr-checks');
    if (!screenshotsEnabled()) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw Error('Missing fixture URL');
    await loadWorkbenchPage(win, url + '?pr-summary&checks');
    await wait("document.querySelectorAll('.queue-item').length===7", 60_000);
    // Checks is warmed for every opened PR that has checks, including one whose checks all passed.
    await js(`(()=>{window.graphWarms=[];window.electronAPI.predictWorkflowGraph=(targets,label)=>{window.graphWarms.push({urls:targets.map(t=>t.url),label});return Promise.resolve()};
      const read=window.electronAPI.getPrChecks;window.electronAPI.getPrChecks=async(input,options)=>{const value=await read(input,options);
        return value&&input.url.endsWith('/151')?{...value,checks:value.checks.filter(c=>c.kind==='check').map(c=>({...c,status:'completed',conclusion:'success'}))}:value};})()`);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Reduce allocations')).click()");
    await clickControl(win.webContents, 'openPr');
    await wait("!!document.querySelector('.pr-description')");
    await wait("window.graphWarms.length>0 && window.__gnosisPredict.idle()");
    assert.deepEqual(await js("window.graphWarms.map(w=>[w.urls.map(u=>u.split('/').pop()),w.label])"), [[['151'], 'pr-tab:checks']],
      'A PR whose checks passed still gets its workflow graph warmed');
    assert.ok((await js<string[]>('window.__gnosisPredict.wanted()')).includes('chunk:workflow-graph'));
    await clickControl(win.webContents, 'queue');
    await wait("document.querySelectorAll('.queue-item').length===7");
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(win.webContents, 'openPr');
    await wait("document.querySelector('[data-checks-tally]')?.textContent.includes('3 failing')");
    await capture('summary-light');
    // Simulate details delivered by the backend preload before opening Checks.
    await js(`(async()=>{
      const read=window.electronAPI.getCheckDetails;
      for(const snapshot of window.checksFixture.snapshots.values()){
        snapshot.details={};
        for(const check of snapshot.checks.filter(c=>['check:1','check:2'].includes(c.id))){
          const value=await read({url:snapshot.url,headSha:snapshot.headSha,id:check.id});
          snapshot.details[check.id]={...value,checkedAt:Date.now(),state:{status:check.status,conclusion:check.conclusion,startedAt:check.startedAt,completedAt:check.completedAt}};
        }
      }
      window.detailReads=[];
      window.electronAPI.getCheckDetails=async(input,options)=>{
        window.detailReads.push(input.id);
        const value=await read(input,options);
        const check=window.checksFixture.snapshots.get(input.url)?.checks.find(c=>c.id===input.id);
        return {...value,checkedAt:Date.now(),state:check&&{status:check.status,conclusion:check.conclusion,startedAt:check.startedAt,completedAt:check.completedAt}};
      };
      window.detailLoadingFlashes=0;
      window.detailObserver=new MutationObserver(()=>{if(['Lint','TypeScript'].includes(document.querySelector('.check-detail-header h2')?.textContent)&&document.querySelector('.check-detail')?.textContent.includes('Loading check details'))window.detailLoadingFlashes++});
      window.detailObserver.observe(document.body,{subtree:true,childList:true});
    })()`);
    // Failing checks make Checks a likely next tab, so Summary loads the graph's code ahead of time.
    await wait("window.__gnosisPredict.wanted().includes('chunk:workflow-graph') && window.__gnosisPredict.idle()");
    await js("document.querySelector('.review-evidence-summary button').click()");
    await wait("document.querySelectorAll('.check-row').length===6");
    await js(`window.graphFallbacks=0;window.graphObserver=new MutationObserver(()=>{if(document.body.innerText.includes('Loading graph view'))window.graphFallbacks++});window.graphObserver.observe(document.body,{subtree:true,childList:true,characterData:true})`);
    await click('Graph');
    // The graph has drawn its jobs; had its code suspended, the fallback would have shown before this.
    await wait("!!document.querySelector('.workflow-host:not([hidden]) .react-flow__node')");
    assert.equal(await js('window.graphFallbacks'), 0, `The graph view opens without its loading fallback: ${JSON.stringify(await js("({wanted:window.__gnosisPredict.wanted(),summary:window.__gnosisPredict.summary(),visible:document.visibilityState,online:navigator.onLine,focus:document.hasFocus()})"))}`);
    await js('window.graphObserver.disconnect()');
    await click('List');
    await wait("document.querySelectorAll('.check-row').length===6");
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Lint')).click()");
    await wait("!!document.querySelector('.check-steps')");
    assert.equal(
      await js("document.querySelector('[role=tab]:not(.workspace-tab-select)[aria-selected=true]')?.getAttribute('data-state')"),
      'active'
    );
    assert.equal(await js("document.body.dataset.checkLogCalls ?? '0'"), '0');
    assert.equal(await js("document.querySelectorAll('.check-row').length"), 6);
    assert.ok(await js("document.querySelector('.check-detail-header')?.textContent.includes('Required')"));
    await capture('desktop-light');
    await js('window.detailLoadingFlashes=0');
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('TypeScript')).click()");
    await wait("document.querySelector('.check-detail-header h2')?.textContent==='TypeScript'");
    assert.equal(await js("window.detailReads.filter(id=>['check:1','check:2'].includes(id)).length"), 0, 'Preloaded jobs render without a detail request');
    assert.equal(await js('window.detailLoadingFlashes'), 0, 'Switching preloaded jobs must not flash a loading state');
    await js(
      `(()=>{const read=window.electronAPI.getCheckDetails;window.resumeDetailRefresh=undefined;window.electronAPI.getCheckDetails=async(...args)=>{if(args[1]?.force && !window.resumeDetailRefresh)await new Promise(resolve=>window.resumeDetailRefresh=resolve);return read(...args)}})()`
    );
    await js(`document.querySelector('[aria-label="Refresh job steps"]').click()`);
    await wait(`!!document.querySelector('.check-detail-refresh') && !!window.resumeDetailRefresh`);
    assert.equal(await js('window.detailLoadingFlashes'), 0, 'Refreshing preserves cached output');
    assert.ok(await js(`document.querySelector('.check-annotations').textContent.includes('reconnect callback')`));
    await capture('cached-refresh-light');
    await js(`window.resumeDetailRefresh()`);
    await wait(`!document.querySelector('.check-detail-refresh')`);
    await js('window.detailObserver.disconnect()');
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Lint')).click()");
    await wait(
      "document.querySelector('.check-detail-header h2')?.textContent==='Lint' && !!document.querySelector('.check-steps')"
    );
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Tests / macOS')).click()");
    await wait("document.querySelector('.check-detail-header h2')?.textContent==='Tests / macOS'");
    const visitedReads = await js<number>('window.detailReads.length');
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Lint')).click()");
    await wait(
      "document.querySelector('.check-detail-header h2')?.textContent==='Lint' && !!document.querySelector('.check-steps')"
    );
    assert.equal(
      await js('window.detailReads.length'),
      visitedReads,
      'Returning to a completed job reuses its details'
    );
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Tests / macOS')).click()");
    await wait("document.querySelector('.check-detail-header h2')?.textContent==='Tests / macOS'");
    await click('Needs attention (3)');
    assert.equal(await js("document.querySelectorAll('.check-row').length"), 3);
    await click('Running (1)');
    assert.equal(await js("document.querySelectorAll('.check-row').length"), 1);
    await click('All checks');
    await js("document.querySelector('.check-annotations button').click()");
    await wait("document.querySelector('[role=tab]:not(.workspace-tab-select)[aria-selected=true]')?.dataset.prTab==='changes'");
    await wait(
      "Array.from(document.querySelectorAll('[data-diff-host]')).some(n=>n.getAttribute('aria-label')==='Source at new line 35') || document.querySelector('[aria-label=\"Source at new line 35\"]') !== null"
    );
    await js(
      "(()=>{const b=[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(b=>b.textContent.startsWith('Checks'));b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()"
    );
    await wait("document.querySelectorAll('.check-row').length===6");
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Tests / macOS')).click()");
    await wait("!!document.querySelector('.check-steps')");
    await click('Load log');
    await wait('!!document.querySelector(\'[aria-label="Job log"]\')');
    assert.equal(await js('document.body.dataset.checkLogCalls'), '1');
    await click('Re-run failed jobs');
    await wait("document.body.dataset.rerunCalls==='1'");
    await wait("document.querySelector('.check-detail').textContent.includes('Rerun requested')");
    assert.ok(
      await js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Re-run failed jobs').disabled")
    );
    // A rerun on the same commit follows the new attempt without a second user action.
    await js(`(()=>{
      const original=window.electronAPI.getCheckDetails;
      window.electronAPI.getCheckDetails=async input=>{
        const value=await original(input);
        return input.id==='check:101' ? {...value,summary:'',text:'',annotations:[],state:{status:'queued',conclusion:null,startedAt:null,completedAt:null},job:{...value.job,id:101,attempt:2,status:'queued',steps:[]}} : value;
      };
      for(const [url,snapshot] of window.checksFixture.snapshots){
        window.checksFixture.snapshots.set(url,{...snapshot,checkedAt:Date.now()+1,checks:snapshot.checks.map(c=>c.id==='check:1'?{...c,id:'check:101',databaseId:101,status:'queued',conclusion:null,startedAt:null,completedAt:null}:c)});
      }
      document.querySelector('[aria-label="Refresh checks"]').click();
    })()`);
    await wait("document.querySelector('.check-detail-header').textContent.includes('Queued')");
    assert.ok(!(await js("!!document.querySelector('.checks-update')")));
    assert.ok(!(await js('!!document.querySelector(\'[aria-label="Job log"]\')')), 'Old attempt logs must be cleared');
    assert.ok(!(await js("document.querySelector('.check-job-steps').textContent.includes('0 of 0')")));
    assert.ok(await js("document.querySelector('.check-detail-header').textContent.includes('Attempt 2')"));
    await capture('rerun-queued');
    await click('Load log');
    await wait('!!document.querySelector(\'[aria-label="Job log"]\')');
    // A refresh must preserve the old detail and log until the reader accepts newer results.
    await js('window.checksFixture.advance();document.querySelector(\'[aria-label="Refresh checks"]\').click()');
    await wait("!!document.querySelector('.checks-update')");
    assert.ok(await js("document.querySelector('[aria-label=\"Job log\"]').textContent.includes('check:101')"));
    await capture('updated-results');
    await click('View latest results');
    await wait("!document.querySelector('.checks-update') && !!document.querySelector('.check-steps')");
    // A slow log response must never appear in the next selected check.
    await js('void (window.electronAPI.getCheckLog=()=>new Promise(resolve=>window.finishCheckLog=resolve))');
    await click('Load log');
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('TypeScript')).click()");
    await wait("document.querySelector('.check-detail-header h2')?.textContent==='TypeScript'");
    // Record whether the late log ever shows, from now until a later selection has rendered.
    await js(
      "window.wrongLogShown=false;window.wrongLogObserver=new MutationObserver(()=>{if(document.querySelector('.check-detail')?.textContent.includes('WRONG JOB LOG'))window.wrongLogShown=true});window.wrongLogObserver.observe(document.body,{subtree:true,childList:true,characterData:true})"
    );
    await js("window.finishCheckLog({text:'WRONG JOB LOG',truncated:false})");
    assert.ok(
      await js("[...document.querySelectorAll('button')].find(b=>b.textContent==='Re-run failed jobs').disabled")
    );
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Buildkite')).click()");
    await wait("document.querySelector('.check-detail').textContent.includes('Not known if required')");
    // A later selection has rendered since the late log arrived, so the log had its chance to show.
    assert.equal(
      await js('window.wrongLogObserver.disconnect(),window.wrongLogShown'),
      false,
      'A late log never shows in another check'
    );
    assert.ok(!(await js("!!document.querySelector('.check-logs')")));
    // Queue checks shortcut preserves the stack and its source groups.
    await loadWorkbenchPage(win, url + '?checks');
    await js("void Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })");
    await waitForWorkbenchQueue(win.webContents);
    await js(
      "document.querySelector('.queue-stack-icon').closest('.queue-item').querySelector('.queue-checks').click()"
    );
    await wait(
      "document.querySelectorAll('.checks-pr-group').length===3 && document.querySelectorAll('.check-row').length===18"
    );
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Tests / macOS')).click()");
    await wait("!!document.querySelector('.check-steps')");
    await capture('stack-light');
    await js(
      "document.querySelector('.checks-list').scrollTop=10000;document.querySelector('.check-detail').scrollTop=10000"
    );
    await wait(
      "document.querySelector('.check-detail-header').getBoundingClientRect().top >= document.querySelector('.check-detail').getBoundingClientRect().top - 1"
    );
    assert.ok(await js("document.querySelector('.check-source').textContent.includes('#120')"));
    await capture('stack-scrolled');
    await js("document.querySelector('.checks-list').scrollTop=0;document.querySelector('.check-detail').scrollTop=0");
    await js("document.documentElement.classList.add('dark')");
    await resize(900, 760);
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    await capture('laptop-dark');
    await resize(620, 760);
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    await capture('narrow-dark');
    // A stale queued list entry must use fresh job state, with a local live clock.
    await js(`(()=>{
      const original=window.electronAPI.getCheckDetails;
      window.stepDetailCalls=0;
      const start=new Date(Date.now()-65_000).toISOString();
      window.electronAPI.getCheckDetails=async input=>{
        if(input.id!=='check:3')return original(input);
        window.stepDetailCalls++;
        const done=!!window.stepsFinished;
        return {...input,title:'Build / Linux',summary:'',text:'',annotations:[],
          state:{status:done?'completed':'in_progress',conclusion:done?'success':null,startedAt:start,completedAt:done?new Date(Date.parse(start)+70_000).toISOString():null},
          job:{id:3,runId:9,attempt:1,status:done?'completed':'in_progress',canRerun:true,steps:[
            {name:'Set up job',number:1,status:'completed',conclusion:'success',startedAt:start,completedAt:new Date(Date.parse(start)+3000).toISOString()},
            {name:'Install dependencies',number:2,status:done?'completed':'in_progress',conclusion:done?'success':null,startedAt:start,completedAt:done?new Date(Date.parse(start)+70_000).toISOString():null},
            {name:'Run unit tests',number:3,status:done?'completed':'pending',conclusion:done?'skipped':null}
          ]}};
      };
      for(const snapshot of window.checksFixture.snapshots.values())snapshot.checks.find(c=>c.id==='check:3').status='queued';
      [...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Build / Linux')).click();
    })()`);
    await wait("document.querySelector('.check-steps [aria-current=step]')?.textContent.includes('Running')");
    assert.ok(await js("document.querySelector('.check-detail-header').textContent.includes('Running')"));
    assert.ok(await js("document.querySelector('.check-steps [data-state=passed]').textContent.includes('3s')"));
    assert.ok(
      await js("document.querySelector('.check-steps [data-state=pending]').textContent.includes('Not started')")
    );
    const initialTime = await js("document.querySelector('[aria-current=step] .check-step-duration').textContent");
    const initialCalls = await js('window.stepDetailCalls');
    await wait(
      `document.querySelector('[aria-current=step] .check-step-duration').textContent!==${JSON.stringify(initialTime)}`
    );
    assert.equal(await js('window.stepDetailCalls'), initialCalls, 'Timer must not request GitHub data');
    // Each tick re-renders only the running step's duration label, not the step list.
    await js('window.__renderCounts={};window.__countRenders=true');
    // Two ticks of the step clock (one a second), then read what they rendered.
    await wait('(window.__renderCounts.CheckStepDuration ?? 0) >= 2');
    const stepRenders = await js<Partial<Record<string, number>>>('window.__countRenders=false;window.__renderCounts');
    assert.ok((stepRenders.CheckStepDuration ?? 0) >= 2, 'The running step duration ticks');
    assert.equal(stepRenders.CheckJobSteps ?? 0, 0, 'Clock ticks do not re-render the step list');
    await resize(1280, 800);
    await capture('running-desktop');
    await resize(900, 760);
    await capture('running-laptop');
    await resize(620, 1000);
    await js("document.querySelector('.check-job-steps').scrollIntoView({block:'end'})");
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    await capture('running-narrow');
    await js('window.stepsFinished=true;document.querySelector(\'[aria-label="Refresh job steps"]\').click()');
    await wait(
      "!document.querySelector('.check-steps [aria-current=step]') && document.querySelector('.check-detail-header').textContent.includes('Passed')"
    );
    assert.ok(await js("document.querySelector('.check-steps').textContent.includes('1m 10s')"));
    assert.ok(await js("document.querySelector('.check-steps [data-state=skipped]').textContent.includes('Skipped')"));
    await capture('finished-narrow');
    // Native subscriptions preserve the pause reason/time and scope a retry to one PR.
    win.setContentSize(1280, 800);
    await loadWorkbenchPage(win, url + '?checks&github-sync');
    await wait("document.querySelectorAll('.queue-item').length===7");
    await js(
      "document.querySelector('.queue-stack-icon').closest('.queue-item').querySelector('.queue-checks').click()"
    );
    await wait("document.querySelectorAll('.checks-pr-group').length===3");
    await js(`(()=>{
      window.forcedCheckUrls=[];
      const original=window.electronAPI.getPrChecks;
      window.electronAPI.getPrChecks=(input,options)=>{if(options?.force)window.forcedCheckUrls.push(input.url);return original(input,options)};
      window.syncFixture.pauseChecks();
    })()`);
    await wait("document.querySelectorAll('.checks-sync-status').length===3");
    assert.ok(
      await js("document.querySelector('.checks-sync-status').textContent.includes('preserve your API allowance')")
    );
    assert.ok(
      await js("document.querySelector('.checks-sync-status').textContent.includes('Automatic updates resume at')")
    );
    await capture('allowance-paused');
    await js("document.querySelector('.checks-sync-status button').click()");
    await wait('window.forcedCheckUrls.length===1');
    assert.equal(await js('window.forcedCheckUrls.length'), 1);
    // Reruns are already followed by the backend; no duplicate foreground refresh.
    await js("[...document.querySelectorAll('.check-row')].find(b=>b.textContent.includes('Tests / macOS')).click()");
    await wait("!!document.querySelector('.check-steps')");
    await click('Re-run failed jobs');
    await wait("document.querySelector('.check-detail').textContent.includes('Rerun requested')");
    assert.equal(await js('window.forcedCheckUrls.length'), 1);
    await capture('rerun-requested');
    // Same-id state transitions also update automatically, including a fast rerun completion.
    await js(`(()=>{
      const snapshot=[...window.checksFixture.snapshots.values()][0];
      window.syncFixture.emit({kind:'checks',url:snapshot.url,value:{...snapshot,checkedAt:Date.now()+1000,
        checks:snapshot.checks.map(c=>c.id==='check:1'?{...c,status:'completed',conclusion:'success',completedAt:new Date().toISOString()}:c)}});
    })()`);
    await wait(
      "document.querySelector('.check-detail-header').textContent.includes('Passed') && !document.querySelector('.check-detail').textContent.includes('Rerun requested')"
    );

    await js(
      "(()=>{const b=[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(b=>b.textContent==='Conversation');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()"
    );
    await wait("[...window.syncFixture.subscriptions.values()].some(s=>s.kind==='checks' && s.priority==='visible')");
    // Bulk reruns include cancellations, deduplicate workflows, and preserve partial success.
    await js(`(()=>{
      const snapshot=[...window.checksFixture.snapshots.values()][0];
      const repo=new URL(snapshot.url).pathname.split('/').slice(0,3).join('/');
      const base=snapshot.checks[0];
      window.bulkCalls=[];window.failBulk=true;
      window.electronAPI.rerunChecks=async request=>{
        window.bulkCalls.push(request);
        if(request.id==='check:22'&&window.failBulk) throw Error('API requests paused. Try again later.');
      };
      window.syncFixture.emit({kind:'checks',url:snapshot.url,value:{...snapshot,checkedAt:Date.now()+5000,checks:[
        {...base,id:'check:20',status:'completed',conclusion:'failure',name:'Test one',url:'https://github.com'+repo+'/actions/runs/20/job/20'},
        {...base,id:'check:21',status:'completed',conclusion:'failure',name:'Test two',url:'https://github.com'+repo+'/actions/runs/20/job/21'},
        {...base,id:'check:22',status:'completed',conclusion:'cancelled',name:'Cancelled build',url:'https://github.com'+repo+'/actions/runs/22/job/22'}
      ]}});
    })()`);
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent==='Re-run failed & cancelled…')");
    await click('Re-run failed & cancelled…');
    await wait("document.querySelectorAll('.bulk-check-rerun-list li').length===2");
    assert.ok(await js("document.querySelector('[role=dialog]').textContent.includes('including those that passed')"));
    await js(
      'Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))'
    );
    await wait("Number(getComputedStyle(document.querySelector('[role=dialog]')).opacity)===1");
    await capture('bulk-rerun-confirmation');
    await click('Re-run workflows');
    await wait("document.querySelector('[role=alert]')?.textContent.includes('API requests paused')");
    assert.deepEqual(await js('window.bulkCalls.map(r=>r.mode)'), ['failed', 'all']);
    assert.ok(await js("document.querySelector('.bulk-check-rerun-list').textContent.includes('Rerun requested')"));
    await js('window.failBulk=false');
    await click('Retry remaining workflows');
    await wait("document.querySelector('[role=dialog]').textContent.includes('All reruns requested')");
    assert.deepEqual(await js('window.bulkCalls.map(r=>r.id)'), ['check:21', 'check:22', 'check:22']);
    await click('Done');
    // Estimates from past runs (lib/check-estimates.ts). Start times are set from the page's clock when the checks
    // arrive, so no time has to pass: 2 of 8 minutes in reads "~6 min left" for the next minute, 13 minutes in is past
    // 1.5 × 8, and a queued job only says Queued.
    await js(`(()=>{
      const snapshot=[...window.checksFixture.snapshots.values()][0];
      const repo=new URL(snapshot.url).pathname.split('/').slice(0,3).join('/');
      const base=snapshot.checks[0];
      const now=Date.now();
      const usual=[480000,480000,480000,480000,480000];
      window.historyReads=[];
      window.electronAPI.getCheckHistory=async request=>{
        window.historyReads.push(request);
        return {77:{checkedAt:now,branch:{'Browser (ubuntu-latest N/5)':usual,'Unit tests':usual,'Package':usual}}};
      };
      const actions=(id,name,status,startedAt)=>({...base,id:'check:'+id,databaseId:id,kind:'check',provider:'GitHub Actions',name,status,conclusion:null,
        startedAt,completedAt:null,url:'https://github.com'+repo+'/actions/runs/500/job/'+id,workflowRun:{id:500,workflowId:77,event:'pull_request'}});
      window.syncFixture.emit({kind:'checks',url:snapshot.url,value:{...snapshot,checkedAt:Date.now()+10000,checks:[
        actions(50,'Browser (ubuntu-latest 2/5)','in_progress',new Date(now-120000).toISOString()),
        actions(51,'Unit tests','in_progress',new Date(now-13*60000).toISOString()),
        actions(52,'Package','queued',null),
        {...base,id:'status:53',databaseId:0,kind:'status',provider:'Buildkite',name:'Buildkite / e2e',status:'in_progress',conclusion:null,
          startedAt:new Date(now-60000).toISOString(),completedAt:null,url:'https://buildkite.com/acme/e2e/builds/1',workflowRun:undefined},
      ]}});
    })()`);
    await wait("document.querySelector('.checks-remaining')?.textContent==='Checks: ~6 min left'");
    await js(
      "(()=>{const b=[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(b=>b.textContent.startsWith('Checks'));b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()"
    );
    const row = (name: string) =>
      `[...document.querySelectorAll('.check-row')].find(b=>b.querySelector('strong')?.textContent===${JSON.stringify(name)})`;
    await wait(`${row('Browser (ubuntu-latest 2/5)')}?.textContent.includes('~6 min left')`);
    assert.ok(await js(`!!${row('Browser (ubuntu-latest 2/5)')}.querySelector('.check-estimate-bar')`), 'A running job shows its progress bar');
    assert.ok(
      await js(`${row('Unit tests')}?.textContent.includes('taking longer than usual (usually 8 min)')`),
      'A job past 1.5 times its estimate says it is taking longer than usual'
    );
    assert.ok(await js(`!${row('Unit tests')}.querySelector('.check-estimate-bar')`));
    assert.ok(await js(`${row('Package')}?.textContent.includes('Queued') && !${row('Package')}.querySelector('.check-estimate')`), 'A queued job says Queued, with no estimate');
    assert.ok(!(await js<boolean>(`${row('Package')}.textContent.includes('left')`)), 'A queued job has no countdown');
    assert.ok(await js(`!${row('Buildkite / e2e')}.querySelector('.check-estimate')`), 'An external status has no estimate');
    // The detail shows the same estimate.
    await js(`${row('Browser (ubuntu-latest 2/5)')}.click()`);
    await wait("document.querySelector('.check-detail-header h2')?.textContent==='Browser (ubuntu-latest 2/5)'");
    await wait("document.querySelector('.check-detail-header .check-estimate')?.textContent==='~6 min left'");
    // A status clock tick re-renders the estimate without asking for history again.
    const reads = await js<number>('window.historyReads.length');
    assert.ok(reads >= 1);
    await js("window.__renderCounts={};window.__countRenders=true;window.dispatchEvent(new Event('focus'))");
    await wait('(window.__renderCounts.CheckEstimate ?? 0) > 0');
    await js('window.__countRenders=false');
    assert.equal(await js('window.historyReads.length'), reads, 'Clock ticks never read history');
    await capture('estimates-light');
    await js("document.documentElement.classList.add('dark')");
    await resize(620, 900);
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    await capture('estimates-narrow-dark');
    await js("document.documentElement.classList.remove('dark')");
    await resize(1280, 800);
    // PR artifacts (GitHub preview) list under the PR's checks and open in the detail pane (components/PrArtifacts.tsx).
    await js(`(()=>{
      window.artifactReads=[];
      // Were its script to run, the artifact would tell this page.
      window.artifactScriptRuns=0;
      addEventListener('message',e=>{if(e.data==='artifact-script-ran')window.artifactScriptRuns++});
      const html='<!doctype html><html><head><title>artifact-fixture</title></head><body><p>Static</p><script>parent.postMessage("artifact-script-ran","*");document.body.insertAdjacentHTML("beforeend","<p id=ran>Script ran</p>")</script></body></html>';
      window.electronAPI.getPrArtifacts=async(input,options)=>{
        window.artifactReads.push({url:input.url,force:!!options?.force,user:!!options?.user});
        const artifact=(number,name,type,body,commitOid)=>({number,name,type,body,commitOid,creator:'octocat',updatedBy:'octocat',updatedAt:'2026-12-16T11:24:15Z'});
        // Every member also reports one artifact GitHub could not serve (503), so the note shows.
        return {state:'ok',url:input.url,headSha:input.headSha,checkedAt:Date.now(),failed:1,artifacts:[
          artifact(1,'Coverage report','generic','# Coverage\\n\\n- Lines: 91%\\n- Branches: 84%\\n\\n\`\`\`ts\\nconst covered = true;\\n\`\`\`',input.headSha),
          artifact(2,'Old benchmark','generic','## Benchmark\\n\\nFrom an earlier push.','a'.repeat(40)),
          artifact(7,'Interactive report','embedded_html',html,null),
        ]};
      };
    })()`);
    await js('document.querySelector(\'[aria-label="Refresh checks"]\').click()');
    // A stack lists each member's artifacts under its own checks.
    await wait("document.querySelectorAll('.artifacts-group').length>0 && [...document.querySelectorAll('.artifacts-group')].every(g=>g.querySelectorAll('.artifact-row').length===3)");
    assert.ok(await js('window.artifactReads.every(r=>r.force&&r.user)'), 'Refresh checks reads artifacts again, past the cache, as interactive work');
    assert.ok(
      await js("[...document.querySelectorAll('.artifacts-group')].every(g=>g.querySelector('[data-artifacts-note=failed] a[data-artifact-open]')?.href.endsWith('/artifacts'))"),
      'Artifacts that could not load leave a note with the Artifacts tab'
    );
    assert.deepEqual(
      await js("[...document.querySelector('.artifacts-group').querySelectorAll('.artifact-row[data-stale]')].map(b=>b.dataset.artifactName)"),
      ['Old benchmark'],
      'Only the artifact pinned to an earlier commit is stale'
    );
    assert.deepEqual(
      await js("[...document.querySelector('.artifacts-group').querySelectorAll('[data-artifact-commit]')].map(n=>n.dataset.artifactCommit)"),
      ['current', 'outdated', 'none'],
      'Each artifact shows its commit status, as GitHub labels it'
    );
    const artifactRow = (name: string) =>
      `[...document.querySelectorAll('.artifact-row')].find(b=>b.dataset.artifactName===${JSON.stringify(name)})`;
    await js(`${artifactRow('Coverage report')}.click()`);
    await wait("document.querySelector('[data-artifact-detail]')?.dataset.artifactDetail==='1'");
    assert.equal(await js("document.querySelectorAll('.artifact-detail .markdown-body li').length"), 2, 'Markdown renders');
    assert.ok(await js("!!document.querySelector('.artifact-detail .markdown-body pre')"), 'Code blocks render');
    assert.ok(await js("document.querySelector('[data-artifact-detail] [data-artifact-open]')?.href.endsWith('/artifacts/1')"), 'Open on GitHub goes to the artifact');
    assert.ok(await js("!document.querySelector('.check-row:not(.artifact-row)[aria-current=true]')"), 'The chosen artifact, not a check, is current');
    assert.ok(await js("!document.querySelector('[data-artifact-stale-note]')"), 'An artifact pinned to the head is not stale');
    assert.ok(await js("!!document.querySelector('.check-detail[aria-label=\"Selected artifact\"]')"), 'The pane is named for the artifact');
    await js(`${artifactRow('Old benchmark')}.click()`);
    await wait("document.querySelector('[data-artifact-detail]')?.dataset.artifactDetail==='2'");
    assert.ok(await js("!!document.querySelector('[data-artifact-stale-note]')"));
    await js(`${artifactRow('Interactive report')}.click()`);
    // HTML opens on its source, as on GitHub; the preview is one click away.
    await wait("document.querySelector('[data-artifact-detail]')?.dataset.artifactDetail==='7' && !!document.querySelector('.artifact-source')");
    assert.ok(await js("!document.querySelector('.artifact-frame')"));
    // Preview shows the page without running its scripts, like GitHub.
    const preview = { loaded: false };
    const onFrameLoad = (_event: unknown, isMainFrame: boolean) => {
      if (!isMainFrame) preview.loaded = true;
    };
    win.webContents.on('did-frame-finish-load', onFrameLoad);
    await js(`document.querySelector('[data-artifact-view=preview]').click()`);
    await wait("!!document.querySelector('[data-artifact-detail] iframe.artifact-frame')");
    assert.ok(await js("document.querySelector('[data-artifact-detail] [data-artifact-open]')?.href.endsWith('/artifacts/7')"), 'Artifact numbers can have gaps');
    assert.equal(await js("document.querySelector('.artifact-frame').getAttribute('sandbox')"), '', 'No sandbox tokens, so no allow-scripts');
    assert.ok(await js("document.querySelector('.artifact-frame').srcdoc.startsWith('<!doctype html><meta http-equiv=\"Content-Security-Policy\"')"));
    assert.ok(await js("!!document.querySelector('[data-artifact-preview-note]')"), 'The preview says links do not open in it');
    const deadline = Date.now() + 10_000;
    while (!preview.loaded && Date.now() < deadline) {
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    win.webContents.off('did-frame-finish-load', onFrameLoad);
    if (!preview.loaded) throw Error('The HTML preview frame never loaded. Frames: ' + win.webContents.mainFrame.framesInSubtree.map((f) => f.url).join(', '));
    const frame = win.webContents.mainFrame.framesInSubtree.find((f) => f !== win.webContents.mainFrame && f.url === 'about:srcdoc');
    assert.ok(frame, 'The preview frame exists');
    // A frame that may not run scripts refuses even the test's own; a running page would also have messaged us.
    await assert.rejects(frame.executeJavaScript('1'), /Script not run|not run/i, 'Scripts do not run in the preview');
    assert.equal(await js('window.artifactScriptRuns'), 0, 'The artifact’s script never ran');
    await capture('artifact-html-light');
    await js(`document.querySelector('[data-artifact-view=source]').click()`);
    await wait("document.querySelector('.artifact-source')?.textContent.includes('<script>')");
    assert.ok(await js("!document.querySelector('.artifact-frame')"));
    await js(`${row('Package')}.click()`);
    await wait("!document.querySelector('.artifact-detail') && document.querySelector('.check-detail-header h2')?.textContent==='Package'");
    assert.equal(await js('window.artifactScriptRuns'), 0, 'The artifact’s script never ran');
    // GitHub refuses every member's artifacts: one scope prompt for the stack, a short line for the others.
    await js(`void (window.electronAPI.getPrArtifacts=async input=>({state:'forbidden',url:input.url,message:'GitHub did not let Gnosis read this PR’s artifacts.'}))`);
    await js('document.querySelector(\'[aria-label="Refresh checks"]\').click()');
    await wait("document.querySelectorAll('[data-artifacts-forbidden]').length===document.querySelectorAll('.checks-pr-group').length");
    assert.equal(await js("document.querySelectorAll('[data-artifacts-forbidden] .github-scope-prompt').length"), 1, 'One scope prompt per subject');
    assert.equal(
      await js("document.querySelectorAll('[data-artifacts-note=forbidden]').length"),
      (await js<number>("document.querySelectorAll('.checks-pr-group').length")) - 1
    );
    console.log('PR Checks browser checks passed');
    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    win.destroy();
    app.exit(1);
  }
});

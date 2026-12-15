import { captureStill, inspectActivity, loadWorkbenchPage, waitFor, waitForStill, waitForWorkbenchQueue, timerProbeSource, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    webPreferences: { backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string) => waitFor(win.webContents, code);
  /**
   * Settles `promise` (a page expression) with `settle`, then resolves once the app has handled it: a reaction added
   * now runs after the app's own await on the promise, and a message posted then arrives after any render that
   * continuation scheduled (React's scheduler posts its work the same way). An ordering, not a delay.
   */
  const afterApp = (settle: string, promise: string) =>
    js(
      `(async()=>{${settle};await ${promise};await new Promise(r=>{const c=new MessageChannel();c.port1.onmessage=()=>r(true);c.port2.postMessage(0)});return true})()`
    );
  const click = (label: string) =>
    js(
      `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)});if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click()})()`
    );
  const fill = (text: string) =>
    js(
      `(()=>{const e=document.querySelector('.global-command input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
  const shots = path.resolve('.impeccable/review/harden-shell');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    // The test shim retries a capture that fails for a passing compositor reason.
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(shots, name + '.png'), (await captureStill(win)).toPNG());
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw Error('Missing fixture URL');
    // Startup failure and optional storage denial cannot strand the queue.
    await loadWorkbenchPage(win, url + '?shell-startup-failure');
    await wait("document.querySelector('.workbench-notice')?.textContent.includes('Retry loading Gnosis')");
    await capture('startup-recovery');
    await js("sessionStorage.setItem('fixture-startup-recovered','true')");
    await click('Retry loading Gnosis');
    await waitForWorkbenchQueue(win.webContents);
    await js("document.querySelector('.queue-row-main').click()");
    assert.equal(await js("!!document.querySelector('.app-titlebar .workspace-menu-trigger')"), true);
    // A newer notification wins even if its older load finishes last.
    await js(
      `(async()=>{window.baseReview=await window.electronAPI.loadReview('fixture');window.loads={};window.electronAPI.loadReview=id=>{let load;const promise=new Promise((resolve,reject)=>{load={resolve,reject}});window.loads[id]={...load,promise};return promise};window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'review',reviewId:'slow-old'}}));window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'review',reviewId:'fast-new'}}));})()`
    );
    await wait('!!window.loads["fast-new"]');
    await js(
      `(()=>{const next=structuredClone(window.baseReview);next.reviewId='fast-new';next.snapshot.subject.id='new-subject';next.snapshot.subject.title='Latest explanation';window.loads['fast-new'].resolve(next)})()`
    );
    await wait("document.querySelector('.pr-overview-heading h1')?.textContent==='Latest explanation'");
    await afterApp("window.loads['slow-old'].resolve(window.baseReview)", "window.loads['slow-old'].promise");
    assert.equal(await js("document.querySelector('.pr-overview-heading h1')?.textContent"), 'Latest explanation');
    await js("window.dispatchEvent(new CustomEvent('fixture-deep-link',{detail:{kind:'review',reviewId:'failed-review'}}))");
    await wait('!!window.loads["failed-review"]');
    await js("window.loads['failed-review'].reject(Error('Saved review could not be read.'))");
    await wait("document.querySelector('.app-toasts')?.textContent.includes('Could not open saved review')");
    // Toasts are grouped notifications, not dialogs, so a check for an open dialog never matches one.
    assert.equal(await js("document.querySelectorAll('.app-toast').length > 0 && !document.querySelector('.app-toast[role=dialog]') && document.querySelector('.app-toast').getAttribute('aria-roledescription') === 'notification'"), true);
    await capture('notification-error');
    // Isolated shell: overlapping activity actions and an older polling response.
    // The page's timers are recorded from its first script on (timerProbeSource), so the check runs the activity poll's interval
    // itself instead of sleeping through its 2 s period.
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    // Scripts for new documents run only while the Page domain is enabled.
    await win.webContents.debugger.sendCommand('Page.enable');
    await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: timerProbeSource,
    });
    await loadWorkbenchPage(win, new URL('shell-hardening.html', url).href);
    await wait("document.querySelectorAll('.activity-task').length===2");
    await js(
      `(async()=>{window.oldTasks=await window.electronAPI.listActivity();window.currentTasks=structuredClone(window.oldTasks);window.reads=0;window.actions=[];window.pendingActions={};window.electronAPI.listActivity=()=>{window.reads++;if(window.reads!==1)return Promise.resolve(structuredClone(window.currentTasks));window.oldPoll=new Promise(resolve=>window.finishOldPoll=resolve);return window.oldPoll};window.electronAPI.activityAction=(id,action)=>{window.actions.push({id,action});return new Promise(resolve=>window.pendingActions[id]=resolve)};})()`
    );
    await wait('window.reads===1');
    // Every interval due within the old 2.2 s window runs now, the activity poll's among them. A poll that did not
    // join the pending read would call listActivity synchronously.
    const ran = await js<{ kind: string; ms: number }[]>('window.__timerProbe.run(2200)');
    assert.ok(ran.some((r) => r.kind === 'interval' && r.ms === 2000), `The activity poll (ActivityDrawer's 2 s interval) ran: ${JSON.stringify(ran)}`);
    assert.equal(await js('window.reads'), 1, 'Slow activity polls are coalesced');
    await inspectActivity(win.webContents, 'first');
    await js("(()=>{const retry=document.querySelector('.activity-actions .activity-primary');retry.click();retry.click()})()");
    await inspectActivity(win.webContents, 'second');
    await js("document.querySelector('.activity-actions .activity-primary').click()");
    await wait('window.actions.length===2');
    await js(
      "window.currentTasks[1].status='completed';window.currentTasks[1].canRetry=false;window.pendingActions.second()"
    );
    await wait("document.querySelectorAll('.activity-task[data-status=completed]').length===1");
    await inspectActivity(win.webContents, 'first');
    assert.equal(
      await js("document.querySelector('.activity-task[data-status=failed] .activity-actions button').disabled"),
      true,
      'Finishing another task does not unlock a pending action'
    );
    await js(
      "window.currentTasks[0].status='completed';window.currentTasks[0].canRetry=false;window.pendingActions.first()"
    );
    await wait("document.querySelectorAll('.activity-task[data-status=completed]').length===2");
    await afterApp('window.finishOldPoll(window.oldTasks)', 'window.oldPoll');
    assert.equal(
      await js("document.querySelectorAll('.activity-task[data-status=completed]').length"),
      2,
      'Old polling data cannot roll back completed work'
    );
    await capture('activity-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('activity-dark');
    // Size the page, not the window (the Windows frame is part of the outer size), and measure only once the
    // resize and the zoom have both landed.
    win.setContentSize(900, 700);
    win.webContents.setZoomFactor(2);
    await wait('innerWidth===450 && innerHeight===350');
    await waitForStill(win.webContents);

    await capture('activity-zoom');
    assert.equal(
      await js(
        "(()=>{const d=document.querySelector('.activity-drawer'),r=d.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&d.scrollWidth<=d.clientWidth+1})()"
      ),
      true
    );
    assert.equal(
      await js(
        "(()=>{const e=document.querySelector('.app-toasts'),r=e.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&e.scrollWidth<=e.clientWidth+1})()"
      ),
      true,
      'Notifications remain reachable at 200% zoom'
    );
    win.webContents.setZoomFactor(1);
    win.setContentSize(1100, 800);
    await click('Close activity');
    await js(
      "window.normalSearch=window.electronAPI.commandSearch;window.electronAPI.commandSearch=()=>Promise.reject(Error('Local search temporarily unavailable.'));void 0"
    );
    await click('Open commands');
    await wait("document.querySelector('.global-command-error')?.textContent.includes('Retry local search')");
    assert.equal(await js("document.querySelector('.global-command-results').textContent.includes('Your work will appear here')"), false);
    await js('void (window.electronAPI.commandSearch=window.normalSearch)');
    await click('Retry local search');
    await wait("!document.querySelector('.global-command-error')");
    await fill('missing remote PR');
    await wait("document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='false'");
    await js(
      'window.remoteCalls=0;window.electronAPI.commandGitHubSearch=()=>{window.remoteCalls++;return new Promise(resolve=>window.finishRemote=resolve)};void 0'
    );
    await click('Search GitHub…');
    await wait('window.remoteCalls===1');
    await wait("document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='true'");
    assert.equal(await js("document.querySelector('.global-command-results').textContent.includes('No local matches')"), false);
    await js(
      "document.querySelector('.global-command-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('.global-command-dialog')");
    await js(
      "window.finishRemote([{url:'https://github.com/o/r/pull/1',number:1,title:'Obsolete remote result',author:'dev',repoOwner:'o',repoName:'r'}]);void 0"
    );
    await click('Open commands');
    await wait("document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='false'");
    assert.equal(
      await js("document.querySelector('.global-command-dialog').textContent.includes('Obsolete remote result')"),
      false
    );
    await js(
      "window.electronAPI.commandGitHubSearch=()=>Promise.resolve([{url:'https://github.com/o/r/pull/2',number:2,title:'Dependency security update',author:'dependabot[bot]',repoOwner:'o',repoName:'r'}]);void 0"
    );
    await fill('dependency');
    await wait("document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='false'");
    await click('Search GitHub…');
    await wait(
      "document.querySelector('.global-command-results').textContent.includes('Matching Dependabot PRs are hidden')"
    );
    await js("document.querySelector('.global-command-scope input[type=checkbox]').click()");
    await wait("document.querySelector('.global-command-results').textContent.includes('Dependency security update')");
    await capture('search-dark');
    await fill('> run slow');
    await wait("document.querySelector('.global-command-results [cmdk-item][aria-selected=true]')?.textContent.includes('Run slow action')");
    assert.equal(await js("!!document.querySelector('.global-command-preview')"), false, 'Commands stay compact');
    await js(
      "(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Run action'));b.click();b.click()})()"
    );
    assert.equal(
      await js("window.actions.filter(a=>a.id==='command').length"),
      1,
      'Repeated activation starts one command'
    );
    await js('window.pendingActions.command()');
    await wait("!document.querySelector('.global-command-dialog')");
    console.log(
      'Shell hardening checks passed: startup recovery, storage denial, stale navigation, action guards, activity freshness, and zoom.'
    );
  } catch (error) {
    console.error(error);
    await capture('failure');
    console.log(await js('document.body.innerText.slice(-4000)'));
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

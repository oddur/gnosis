import { clickControl } from './workbench-controls';
import { captureStill, loadWorkbenchPage, waitFor, waitForValue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseWorkspaceMenuItem } from './workspace-menu';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (expression: string) => waitFor(win.webContents, expression);
  const click = (label: string) =>
    js(`[...document.querySelectorAll('button')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(os.tmpdir(), `gnosis-onboarding-${name}.png`), (await captureStill(win)).toPNG());
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw new Error('Missing fixture URL');
    await loadWorkbenchPage(win, url + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect')");
    await wait("!!document.querySelector('.getting-started-guide')");
    // Someone who completed setup still gets Getting started's own Set up workspace button.
    await js(`sessionStorage.setItem('fixture-onboarding', JSON.stringify({ completed: true }))`);
    await loadWorkbenchPage(win, url + '?onboarding');
    await waitFor(win.webContents, "!!document.querySelector('.getting-started-guide[data-setup-action=start]')", {
      dump: "({saved: sessionStorage.getItem('fixture-onboarding'), start: document.querySelector('.getting-started')?.className ?? null, connect: document.querySelector('.workbench-connect, .getting-started-connected')?.textContent ?? null, dialogs: [...document.querySelectorAll('[role=dialog]')].map(d=>d.className), regions: [...document.querySelectorAll('.setup-resume')].map(r=>r.textContent), main: document.querySelector('main')?.textContent.slice(0, 400) ?? document.body.textContent.slice(0, 400)})",
    });
    await js(`sessionStorage.removeItem('fixture-onboarding')`);
    await loadWorkbenchPage(win, url + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect') && !!document.querySelector('.getting-started-guide')");
    assert.equal(await js("!!document.querySelector('.setup-dialog, .github-auth-dialog')"), false);
    await wait("document.querySelectorAll('.sample-row').length===5");
    assert.equal(await js("!!document.querySelector('.example-review')"), false, 'sample diffs load on demand');
    await js(`window.generationCalls=0; window.statusCalls=0; window.metadataReads=0;
      const metadata=window.electronAPI.getPrMetadata;
      window.electronAPI.getPrMetadata=url=>{window.metadataReads++;return metadata(url)};
      const getStatus=window.electronAPI.getPrStatus;
      window.electronAPI.getPrStatus=(...args)=>{window.statusCalls++;return getStatus(...args)};
      void (window.electronAPI.startReview=()=>{window.generationCalls++;return Promise.reject(new Error('Generation must not run'))})`);
    win.webContents.setZoomFactor(1);
    await wait("document.querySelector('.getting-started')?.textContent.includes('needs setup')");
    assert.equal(await js("document.querySelectorAll('.queue-empty').length"), 0);
    assert.equal(await js("document.querySelector('.getting-started-setup').open"), false);
    assert.equal(await js("document.querySelector('.workbench-connect').closest('.getting-started') !== null"), true);
    await capture('light');
    const sampleView = (name: string) => js(`[...document.querySelectorAll('.example-views button')].find(b=>b.textContent.trim()===${JSON.stringify(name)}).click()`);
    const guideStep = (step: number | 'complete') => wait(`document.querySelector('.sample-guide')?.dataset.step==='${step}'`);
    await click('Take a guided review');
    await guideStep(1);
    await sampleView('Explanation');
    await guideStep(2);
    await click('Find commit P');
    await guideStep(3);
    const parentNode = "document.querySelector('.stack-sample [data-diagram-id=squash-history] .dg-linked[data-node=P]')";
    await wait('!!' + parentNode);
    await js(`${parentNode}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
    await wait("document.querySelector('.sample-change .example-file')?.textContent==='lib/stack-ancestry.ts'");
    await guideStep(4);
    await click('Back to queue');
    await wait("document.activeElement?.textContent.trim()==='Resume guided review'");
    await click('Resume guided review');
    await guideStep(4);
    await click('Show inline notes');
    await guideStep(5);
    await wait("document.querySelector('.sample-change')?.textContent.includes('Finding the old ID')");
    await js("document.querySelector('.sample-change .example-file-bar input').click()");
    await guideStep('complete');
    assert.equal(await js("!!document.querySelector('.sample-guide [data-guide-action=setup]')"), true, 'setup is not completed: the guide offers it');
    await wait("document.querySelector('.sample-changes [role=status]')?.textContent.includes('1 of 7')");
    await sampleView('Explanation');
    await wait("document.querySelector('.stack-sample .explanation-file-progress')?.textContent.includes('1/7')");
    await click('Back to queue');
    await wait("document.activeElement?.textContent.trim()==='Take a guided review'");
    await js(`document.querySelector('[data-sample="500"]').click()`);
    await wait("document.querySelector('.example-file')?.textContent==='retries.ts'");
    await js("document.querySelector('.example-file-bar input').click()");
    await wait("document.querySelector('.example-progress')?.textContent.includes('1 of 2 files viewed')");
    await click('Show test');
    await wait("document.querySelector('.example-file')?.textContent==='retries.test.ts' && !document.querySelector('.example-file-bar input').checked");
    await js("document.querySelector('.example-file-bar input').click()");
    await wait("document.querySelector('.example-progress')?.textContent.includes('Sample complete')");
    await click('Finish sample');
    await wait("document.activeElement?.getAttribute('aria-label')==='Pull request URL'");
    await js("document.documentElement.classList.add('dark')");
    await js(`document.querySelector('[data-sample="428"]').click()`);
    await wait("document.querySelector('.example-file')?.textContent==='src/dispatch.ts' && !!document.querySelector('.example-review .inline-code-explanation')");
    await js("document.querySelector('.example-file-bar input').click()");
    await sampleView('Overview');
    await wait("!!document.querySelector('.example-content h3') && !document.querySelector('.example-patch')");
    await sampleView('Changes');
    await wait("document.querySelector('.example-file-bar input')?.checked && !document.querySelector('.example-topic')");
    await sampleView('Next sample');
    await wait("document.querySelector('.example-file')?.textContent==='src/file-tree.ts' && !document.querySelector('.example-file-bar input').checked");
    await sampleView('Next sample');
    await wait("document.querySelector('.example-file')?.textContent==='src/connect.ts'");
    await sampleView('Next sample');
    await wait("document.querySelector('.example-file')?.textContent==='retries.ts' && !!document.querySelector('.example-review .inline-code-explanation')");
    await click('Test');
    await wait("document.querySelector('.example-file')?.textContent==='retries.test.ts' && document.querySelector('.example-review .inline-code-explanation')?.textContent.includes('assertion')");
    await capture('dark');
    await click('Fix');
    await wait("document.querySelector('.example-file')?.textContent==='retries.ts'");
    await click('Back to queue');
    await wait("document.activeElement?.dataset.sample==='500' && !!document.querySelector('.getting-started-actions')");
    assert.equal(await js('window.metadataReads + window.generationCalls + window.statusCalls'), 0);
    assert.equal(await js('window.electronAPI.loadPreferences().then(p=>p.firstRunSeen)'), false);
    win.setSize(900, 700);
    await wait('innerWidth<=900 && innerHeight<=700');
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    assert.equal(
      await js("document.querySelector('.getting-started-actions').getBoundingClientRect().bottom < innerHeight-90"),
      true
    );
    await capture('narrow');
    const paste = (value: string) => js(
      `(()=>{const i=document.querySelector('[aria-label="Pull request URL"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await paste('not a PR');
    await click('Open this PR');
    await wait("document.activeElement.getAttribute('aria-describedby')==='pr-url-error'");
    assert.equal(await js("document.querySelector('#pr-url-error').textContent.includes('https://github.com/owner/repo/pull/123')"), true);
    assert.equal(await js('window.metadataReads'), 0);
    await paste('https://github.com/klang/engine/pull/120/files#diff');
    await wait("!document.querySelector('#pr-url-error')");
    await click('Open this PR');
    await wait("!!document.querySelector('.pr-summary-page')");
    assert.equal(await js('window.generationCalls'), 0);
    assert.equal(await js('window.electronAPI.loadPreferences().then(p=>p.firstRunSeen)'), false);
    await wait("!!document.querySelector('.pr-summary-page .pr-description')");
    assert.equal(await js('window.statusCalls'), 0);
    assert.equal(await js('window.metadataReads'), 1);
    await capture('public');
    await js("document.querySelector('.pr-overview-tabs [data-tour=changes]').dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))");
    await wait("!!document.querySelector('.pr-changes-tab[data-state=active] .explanation-empty-actions button')");
    await js("document.querySelector('.pr-changes-tab[data-state=active] button').click()");
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Close');
    await wait("!document.querySelector('.github-auth-dialog')");
    await click('Back to conversation');
    await wait("!!document.querySelector('.pr-summary-content[data-state=active]')");
    // Explanation reads the diff from GitHub too: signed out, it asks for sign-in instead of offering Generate.
    await js("document.querySelector('.pr-overview-tabs [data-tour=explanation]').dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))");
    await wait("!!document.querySelector('.pr-changes-tab[data-state=active] .explanation-empty-actions button')");
    assert.equal(await js("!!document.querySelector('.pr-changes-tab[data-state=active] :is(.explanation-setup-body, .explanation-setup-footer)')"), false);
    await js("document.querySelector('.pr-changes-tab[data-state=active] .explanation-empty-actions button').click()");
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Close');
    await wait("!document.querySelector('.github-auth-dialog')");
    assert.equal(await js('window.generationCalls + window.statusCalls'), 0);
    await js("document.querySelector('.pr-changes-tab[data-state=active] .explanation-empty-actions button:last-child').click()");
    await wait("!!document.querySelector('.pr-summary-content[data-state=active]')");
    await click('AI setup');
    await wait("!!document.querySelector('#ai-setup-title')");
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    // Replaying the sample from a real PR leaves its active tab intact.
    await js(chooseWorkspaceMenuItem('[aria-label="Try a sample review"]'));
    await wait("document.querySelector('.sample-replay .explanation-file-progress')?.textContent.includes('0/7')");
    await sampleView('Start guide');
    await guideStep(1);
    await wait("document.activeElement?.matches('.sample-guide-actions button:first-child')");
    await click('Skip guide');
    await wait("!document.querySelector('.sample-guide') && document.activeElement?.matches('.sample-replay .example-views [aria-pressed=true]')");
    await js("document.querySelector('.sample-replay [data-slot=dialog-close]').click()");
    await wait("!document.querySelector('.sample-replay') && document.activeElement?.matches('.workspace-menu-trigger') && !!document.querySelector('.pr-summary-content[data-state=active]')");
    await js(chooseWorkspaceMenuItem('[aria-label="Help and terminology"]'));
    await click('Run setup again');
    await wait("!!document.querySelector('.setup-dialog') && !!document.querySelector('.pr-summary-page')");
    await clickControl(win.webContents, 'setupPause');
    await wait("!document.querySelector('.setup-dialog')");
    await clickControl(win.webContents, 'queue');
    await wait("!!document.querySelector('.getting-started')");
    // Expand only the setup needed, and keep each recovery route usable.
    await js("document.querySelector('.getting-started-setup summary').click()");
    await click('AI setup');
    await wait("!!document.querySelector('#ai-setup-title')");
    await js(
      "window.electronAPI.checkCliInstalled=()=>Promise.reject(new Error('check failed'));document.querySelector('[data-slot=dialog-close]').click()"
    );
    await wait("document.querySelector('.getting-started-setup').textContent.includes('Could not check')");
    await js(
      "void (window.electronAPI.checkCliInstalled=()=>Promise.resolve({installed:true,resolvedPath:'/fixture/codex'}))"
    );
    await click('Check again');
    await wait("document.querySelector('.getting-started-setup').textContent.includes('found. Make sure')");
    await js(
      `window.selectOption('[aria-label="Review model"]', 'gpt-6.2-sol')`
    );
    await wait("document.querySelector('.getting-started-setup').textContent.includes('Codex found')");
    await click('AI setup');
    await wait("!!document.querySelector('#ai-setup-title')");
    await click('Run setup again →');
    await wait("!document.querySelector('#ai-setup-title') && !!document.querySelector('.setup-dialog')");
    await clickControl(win.webContents, 'setupPause');
    await wait("!document.querySelector('.setup-dialog')");
    // The previously visited signed-out PR can still have a sign-in button in a hidden workspace.
    const connect = '[data-workspace-active=true] .getting-started .workbench-connect button:not(.getting-started-guide)';
    await wait(`document.querySelector('${connect}')?.checkVisibility()`);
    await js(`document.querySelector('${connect}').click()`);
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Sign in through browser');
    await wait("!!document.querySelector('.getting-started-connected')");
    await wait("!document.querySelector('.github-auth-dialog')");
    assert.equal(await js("document.querySelectorAll('.queue-empty').length"), 0);
    await capture('connected');
    await click('Dismiss setup');
    await wait("!document.querySelector('.getting-started')");
    await loadWorkbenchPage(win, url + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect')");
    if (await js("!!document.querySelector('.github-auth-dialog')")) {
      await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Continue with local reviews')");
      await click('Continue with local reviews');
      await wait("!document.querySelector('.github-auth-dialog')");
    }
    win.webContents.setZoomFactor(1);
    await wait("!!document.querySelector('.workbench-connect')");
    assert.equal(await js("!!document.querySelector('.getting-started')"), false);
    await js(chooseWorkspaceMenuItem('[aria-label="Help and terminology"]'));
    await wait("!!document.querySelector('.workbench-help')");
    assert.equal(
      await js(
        "['Saved view','Viewed file','Inline explanation'].every(t=>[...document.querySelectorAll('.workbench-help summary')].some(s=>s.textContent===t))"
      ),
      true
    );
    await js(
      "document.querySelector('.workbench-help [data-help=explanations] summary').click()"
    );
    const unzoomed = await js<number>('innerWidth');
    win.webContents.setZoomFactor(2);
    await wait(`innerWidth<=${Math.ceil(unzoomed / 2) + 1}`);
    await waitForValue(
      win.webContents,
      "document.querySelector('.workbench-help').getBoundingClientRect().right<=innerWidth && document.querySelector('.workbench-help').getBoundingClientRect().bottom<=innerHeight",
      true
    );
    await capture('help-zoom');
    win.webContents.setZoomFactor(1);
    // A public PR stays open on the requested tab across the account switch.
    await js("sessionStorage.clear()");
    await loadWorkbenchPage(win, url + '?onboarding');
    await wait("!!document.querySelector('.getting-started .queue-url input')");
    await paste('https://github.com/klang/engine/pull/120');
    await click('Open this PR');
    await wait("!!document.querySelector('.pr-summary-page .pr-description')");
    await js("document.querySelector('.pr-overview-tabs [data-tour=changes]').dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))");
    await wait("!!document.querySelector('.pr-changes-tab[data-state=active] .explanation-empty-actions button')");
    await js("document.querySelector('.pr-changes-tab[data-state=active] button').click()");
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Sign in through browser');
    await wait("!document.querySelector('.github-auth-dialog') && !!document.querySelector('.pr-changes-tab[data-state=active] .changes-file-tree')");
    await capture('resumed');

    console.log(
      'Onboarding checks passed: first value without AI, progressive setup, recovery, provider switch, replay/focus, dismissal, terminology and laptop/zoom layouts.'
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    await capture('failure').catch(() => {});
  } finally {
    win.webContents.setZoomFactor(1);
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

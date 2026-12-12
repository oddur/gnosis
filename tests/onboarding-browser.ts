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
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = async (expression: string) => {
    for (let n = 0; n < 160; n++) {
      if (await js(expression)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Timed out: ' + expression);
  };
  const click = (label: string) =>
    js(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);
  const tab = (label: string) =>
    js(
      `[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].find(t=>t.textContent===${JSON.stringify(label)}).dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))`
    );
  const capture = async (name: string) => {
    await js('document.fonts.ready');
    fs.writeFileSync(
      path.join(os.tmpdir(), `gnosis-onboarding-${name}.png`),
      (await win.webContents.capturePage()).toPNG()
    );
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw new Error('Missing fixture URL');
    await win.loadURL(url + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect')");
    assert.equal(await js("!!document.querySelector('.github-auth-dialog')"), false);
    await wait(
      "document.querySelector('.example-review .inline-code-explanation')?.textContent.includes('disables retries')"
    );
    await js(`window.generationCalls=0; window.statusCalls=0; window.metadataReads=0;
      const metadata=window.electronAPI.getPrMetadata;
      window.electronAPI.getPrMetadata=url=>{window.metadataReads++;return metadata(url)};
      window.electronAPI.getPrStatus=()=>{window.statusCalls++;return Promise.reject(new Error('Not authenticated'))};
      void (window.electronAPI.startReview=()=>{window.generationCalls++;return Promise.reject(new Error('Generation must not run'))})`);
    win.webContents.setZoomFactor(1);
    await wait("document.querySelector('.getting-started')?.textContent.includes('needs setup')");
    assert.equal(await js("document.querySelectorAll('.queue-empty').length"), 0);
    assert.equal(await js("document.querySelector('.getting-started-setup').open"), false);
    assert.equal(await js("document.querySelector('.workbench-connect').closest('.getting-started') !== null"), true);
    await capture('light');
    await js("document.documentElement.classList.add('dark')");
    await click('Test');
    await wait("document.querySelector('.example-review .inline-code-explanation')?.textContent.includes('assertion')");
    assert.equal(await js("document.querySelector('.example-file').textContent"), 'retries.test.ts');
    await capture('dark');
    await click('Fix');
    await wait("document.querySelector('.example-file').textContent==='retries.ts'");
    assert.equal(await js('window.metadataReads + window.generationCalls'), 0);
    win.setSize(900, 700);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    assert.equal(
      await js("document.querySelector('.getting-started-actions').getBoundingClientRect().bottom < innerHeight-90"),
      true
    );
    await capture('narrow');
    const paste = (value: string) =>
      js(
        `(()=>{const i=document.querySelector('[aria-label="Pull request URL"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));})()`
      );
    await paste('not a PR');
    await click('Open PR overview');
    await wait("document.activeElement.getAttribute('aria-describedby')==='pr-url-error'");
    assert.equal(await js('window.metadataReads'), 0);
    await paste('https://github.com/klang/engine/pull/120/files#diff');
    await wait("!document.querySelector('#pr-url-error')");
    await click('Open PR overview');
    await wait("!!document.querySelector('.pr-summary-page')");
    assert.equal(await js('window.generationCalls'), 0);
    assert.equal(await js('window.electronAPI.loadPreferences().then(p=>p.firstRunSeen)'), false);
    assert.equal(await js('window.statusCalls'), 0);
    assert.equal(await js('window.metadataReads'), 1);
    await capture('public');
    await tab('Changes');
    await wait(
      "document.querySelector('.pr-changes-tab[data-state=active]')?.textContent.includes('Sign in to inspect')"
    );
    await js("document.querySelector('.pr-changes-tab[data-state=active] button').click()");
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Close');
    await wait("!document.querySelector('.github-auth-dialog')");
    await tab('Commits');
    await wait("document.querySelector('[role=tab][data-state=active]')?.textContent==='Commits'");
    await click('Back to summary');
    await tab('Explanation');
    await wait("document.querySelector('.pr-explanation-workspace h2')?.textContent.includes('Set up')");
    await capture('needs-setup');
    await click('AI setup');
    await wait("!!document.querySelector('#ai-setup-title')");
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    await js('document.querySelector(\'[aria-label="Help and terminology"]\').click()');
    await click('Show getting started');
    await wait("!!document.querySelector('.getting-started') && !document.querySelector('.pr-summary-page')");
    await wait("document.activeElement.id === 'getting-started-title'");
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
    await js(`window.selectOption('[aria-label="Review model"]', 'codex:gpt-6.1-sol')`);
    await wait("document.querySelector('.getting-started-setup').textContent.includes('Codex found')");
    await click('AI setup');
    await wait("!!document.querySelector('#ai-setup-title')");
    await click('Show getting started →');
    await wait("!document.querySelector('#ai-setup-title') && document.activeElement.id === 'getting-started-title'");
    await click('Sign in to GitHub');
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Sign in through browser');
    await wait("!!document.querySelector('.getting-started-connected')");
    await wait("!document.querySelector('.github-auth-dialog')");
    assert.equal(await js("document.querySelectorAll('.queue-empty').length"), 0);
    await capture('connected');
    await click('Skip');
    await wait("!document.querySelector('.getting-started')");
    await win.loadURL(url + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect')");
    if (await js("!!document.querySelector('.github-auth-dialog')")) {
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await click('Continue with local reviews');
      await wait("!document.querySelector('.github-auth-dialog')");
    }
    win.webContents.setZoomFactor(1);
    await wait("!!document.querySelector('.workbench-connect')");
    assert.equal(await js("!!document.querySelector('.getting-started')"), false);
    await js('document.querySelector(\'[aria-label="Help and terminology"]\').click()');
    await wait("!!document.querySelector('.workbench-help')");
    assert.equal(
      await js(
        "['Saved view','Viewed file','Inline explanation'].every(t=>[...document.querySelectorAll('.workbench-help summary')].some(s=>s.textContent===t))"
      ),
      true
    );
    await js(
      "[...document.querySelectorAll('.workbench-help summary')].find(s=>s.textContent==='Get more from a review').click()"
    );
    win.webContents.setZoomFactor(2);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(
      await js(
        "document.querySelector('.workbench-help').getBoundingClientRect().right<=innerWidth && document.querySelector('.workbench-help').getBoundingClientRect().bottom<=innerHeight"
      ),
      true
    );
    await capture('help-zoom');
    win.webContents.setZoomFactor(1);
    // A public PR stays open on the requested tab across sign-in.
    await js('sessionStorage.clear()');
    await win.loadURL(url + '?onboarding');
    await wait("!!document.querySelector('.getting-started .queue-url input')");
    await paste('https://github.com/klang/engine/pull/120');
    await click('Open PR overview');
    await wait("!!document.querySelector('.pr-summary-page')");
    await tab('Changes');
    await wait("!!document.querySelector('.pr-changes-tab[data-state=active] .explanation-empty-actions button')");
    await js("document.querySelector('.pr-changes-tab[data-state=active] button').click()");
    await wait("!!document.querySelector('.github-auth-dialog')");
    await click('Sign in through browser');
    await wait("!document.querySelector('.github-auth-dialog') && !!document.querySelector('.changes-file-tree')");
    await tab('Summary');
    await wait("!!document.querySelector('.pr-details')");
    assert.equal(await js("document.body.innerText.includes('Connect GitHub to comment')"), false);
    await capture('resumed');
    await win.loadURL(url + '?pr-summary');
    await wait("!!document.querySelector('.queue-item')");
    await js('document.querySelector(\'[aria-label="Help and terminology"]\').click()');
    await click('Show getting started');
    await wait("document.activeElement.id === 'getting-started-title'");
    assert.equal(
      await js("!!document.querySelector('.queue-item') && !document.querySelector('.example-review')"),
      true
    );
    await capture('queue');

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

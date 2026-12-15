import { clickControl } from './workbench-controls';
import { normalizeSetup } from '../lib/onboarding';
import { captureStill, setViewport, inspectActivity, loadWorkbenchPage, reloadWorkbenchPage, waitFor, waitForValue, waitForWorkbenchQueue, timerProbeSource, screenshotsEnabled, settleStill } from './workbench-ready';
import { contrastRatio } from '../lib/code-contrast';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chooseWorkspaceMenuItem } from './workspace-menu';
app.on('window-all-closed', () => {});
void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: true,
    width: 1280,
    height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  window.webContents.on('console-message', (_event, _level, message) => console.log('renderer:', message));
  const js = async <T = unknown>(code: string): Promise<T> => {
    try {
      return (await window.webContents.executeJavaScript(code)) as T;
    } catch (error) {
      throw new Error(`Browser assertion failed: ${code}\n${String(error)}`);
    }
  };
  const match = (actual: unknown, pattern: RegExp) => assert.match(String(actual), pattern);
  const fixtureUrl = process.env.GNOSIS_WORKBENCH_URL;
  if (!fixtureUrl) throw new Error('Missing workbench fixture URL');
  const wait = (expression: string, dump?: string) => waitFor(window.webContents, expression, { dump });
  const expectValue = (expression: string, expected: unknown, message?: string) =>
    waitForValue(window.webContents, expression, expected, message);
  /** After setSize or setZoomFactor, the page lays out at the window's content size and zoom. */
  const laidOut = () => {
    const [width, height] = window.getContentSize();
    const zoom = window.webContents.getZoomFactor();
    return wait(`Math.abs(innerWidth-${width / zoom})<=1 && Math.abs(innerHeight-${height / zoom})<=1`);
  };
  /**
   * Resolves once the page has run every task queued before this call. React queues its renders as tasks (a
   * MessageChannel message, as this is), so a state change made before the call is on screen after it. An ordering,
   * not a delay.
   */
  const afterQueuedTasks = () =>
    js('new Promise(r=>{const c=new MessageChannel();c.port1.onmessage=()=>r(true);c.port2.postMessage(0)})');
  const click = async (text: string) => {
    await wait(`[...document.querySelectorAll('button')].some(b=>b.checkVisibility({visibilityProperty:true})&&(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}))`);
    await js(
      `(()=>{const b=[...document.querySelectorAll('button')].filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}));if(!b)throw new Error('Missing button: '+${JSON.stringify(text)});b.click();})()`
    );
  };
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'gnosis-workbench-screenshots');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(window);
    fs.writeFileSync(path.join(shots, name + '.png'), (await captureStill(window)).toPNG());
  };
  try {
    await loadWorkbenchPage(window, fixtureUrl);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await waitForWorkbenchQueue(window.webContents);

    await js(
      `window.selectOption('[aria-label="Review model"]', 'gpt-6.2-astra')`
    );
    assert.equal(await js('window.electronAPI.loadPreferences().then(p => p.model)'), 'gpt-6.2-astra');
    assert.equal(
      await js('window.electronAPI.loadPreferences().then(p => p.proactiveReviewOverrides)'),
      true,
      'The explanation model must preserve the separate briefing selection'
    );
    await js(chooseWorkspaceMenuItem('[aria-label="Settings"]'));
    await wait(`!!document.querySelector('[aria-label="Ignore Dependabot PRs"]')`);
    assert.equal(
      await js(`document.querySelector('[aria-label="Ignore Dependabot PRs"]').getAttribute('aria-checked')`),
      'true'
    );
    await js(`document.querySelector('[aria-label="Ignore Dependabot PRs"]').click()`);
    assert.equal(await js(`window.electronAPI.loadPreferences().then(p=>p.ignoreDependabotPrs)`), false);
    await js(`document.querySelector('[data-slot="dialog-close"]').click()`);
    await js(chooseWorkspaceMenuItem('[aria-label="Settings"]'));
    await wait(
      `document.querySelector('[aria-label="Ignore Dependabot PRs"]')?.getAttribute('aria-checked') === 'false'`
    );
    await js(`document.querySelector('[aria-label="Ignore Dependabot PRs"]').click()`);
    await js(`document.querySelector('[data-slot="dialog-close"]').click()`);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await wait("document.querySelector('.briefing-panel')?.textContent.includes('Cancellation must release')");
    match(await js(`document.querySelector('[aria-label="Briefing model"]').textContent`), /Sonnet 5.5/);
    await js('document.querySelector(\'.queue-disclosure[aria-label*="Introduce"]\').click()');
    assert.equal(await js("document.querySelectorAll('.queue-member').length"), 3);
    await capture('queue-light');
    await click('Briefings');
    await click('Briefing settings');
    await wait("!!document.querySelector('#settings-briefing-limit')");
    assert.equal(await js("document.querySelector('#settings-briefing-limit').value"), '10');
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    await wait("!document.querySelector('[role=dialog]')");

    // Activity is a capsule in the title bar, before Search; the workspace reaches the window's bottom edge.
    await wait("document.querySelector('.activity-capsule')?.getAttribute('aria-label')?.includes('2 running · 1 queued · 1 task failed · 2 ready')");
    assert.equal(
      await js(
        "(()=>{const c=document.querySelector('.app-titlebar .activity-capsule').getBoundingClientRect();const s=[...document.querySelectorAll('.workspace-menu-search')].find(b=>b.checkVisibility()).getBoundingClientRect();return c.right<=s.left&&c.top>=0&&c.bottom<=document.querySelector('.app-titlebar').getBoundingClientRect().bottom})()"
      ),
      true,
      'The capsule sits in the title bar, just before Search'
    );
    assert.equal(await js("Math.round(document.querySelector('.workspace-shell').getBoundingClientRect().bottom)===innerHeight"), true);
    // Native Windows runners can clamp the initial window below the width that allows pinning.
    await setViewport(window, 1280, 800);
    const toolbarY = await js("document.querySelector('.queue-toolbar').getBoundingClientRect().y");
    await js("document.querySelector('.activity-trigger').click()");
    await wait("document.querySelectorAll('.activity-task').length === 6");
    assert.equal(await js("document.querySelector('.queue-toolbar').getBoundingClientRect().y"), toolbarY);
    await click('Pin activity');
    await wait("!!document.querySelector('.activity-drawer[data-pinned]')");
    await settleStill(window);
    assert.ok(await js("document.querySelector('#main-content').getBoundingClientRect().right <= document.querySelector('.activity-drawer').getBoundingClientRect().left + 1"));
    await click('Pin activity');
    await wait("!!document.querySelector('.activity-drawer:not([data-pinned])')");
    await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await laidOut();
    await click('Failed 1');
    await wait("document.querySelectorAll('.activity-task').length===1 && !!document.querySelector('.activity-task[data-status=failed] .activity-inspection')");
    await click('All 6');
    await inspectActivity(window.webContents, 'review:running');
    // A running explanation expands into its stages; other running work keeps its progress bar.
    assert.match(
      await js<string>(
        "[...document.querySelectorAll('.activity-task')].find(t=>t.textContent.includes('Improve worker recovery')).querySelector('.task-subrows > .task-row[data-status=running]').textContent"
      ),
      /Write topics.*4 of 15/
    );
    await js("document.querySelector('.activity-toggle[aria-expanded=true]').dispatchEvent(new KeyboardEvent('keydown',{key:'j',bubbles:true}))");
    await wait(`document.activeElement?.closest('.activity-task')?.dataset.taskId==='exploration:running' && document.activeElement.ariaExpanded==='true'`);
    assert.equal(await js("document.querySelectorAll('.activity-inspection').length"), 1);
    assert.equal(
      await js("document.querySelectorAll('.activity-list [role=progressbar]:not([aria-valuenow])').length"),
      1
    );
    await inspectActivity(window.webContents, 'review:running');
    await capture('activity-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('activity-dark');
    await js(
      "document.querySelector('.activity-drawer').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    assert.equal(await js("document.activeElement === document.querySelector('.activity-trigger')"), true);
    // Having seen the results, only running work remains in the capsule.
    await wait("document.querySelector('.activity-capsule')?.getAttribute('aria-label')==='Activity: 2 running · 1 queued'");
    await js("document.querySelector('.activity-trigger').click()");
    await inspectActivity(window.webContents, 'review:running');
    await js(
      "[...document.querySelectorAll('.activity-task')].find(t=>t.textContent.includes('Improve worker recovery')).querySelector('.activity-actions button').click()"
    );
    await wait("document.querySelector('.activity-summary')?.textContent.includes('1 running')");
    await inspectActivity(window.webContents, 'review:failed');
    await click('Retry');
    await wait("document.querySelector('.activity-summary')?.textContent.includes('2 running')");
    await js(`document.querySelector('[aria-label="Close activity"]').click()`);

    await js("document.documentElement.classList.add('dark')");
    await capture('queue-dark');
    await clickControl(window.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await capture('overview-dark');
    assert.ok(await js("document.querySelector('.activity-capsule')?.getAttribute('aria-label')?.includes('2 running')"));
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await wait("!!document.querySelector('.review-narrative')");
    assert.equal(await js("document.querySelectorAll('.source-attribution').length"), 1);
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    // A topic's file header is Changes' code-tier header (#157 parity).
    assert.equal(await js("document.querySelectorAll('[data-explanation-section=\"1\"] .review-file-group > .changes-file-header').length"), 1);
    match(await js("document.querySelector('.review-file-summary').textContent"), /Limits pending commands/);
    match(await js("document.querySelector('.review-file-group .changes-file-stats').textContent"), /modified/);
    match(
      await js("document.querySelector('.review-file-group .changes-file-counts').getAttribute('aria-label')"),
      /6 added lines, 1 removed line/
    );
    await capture('review-dark');
    await click('Diff appearance');
    await wait("!!document.querySelector('[role=dialog] select')");
    await capture('diff-appearance-dark');
    await js(
      "[...document.querySelectorAll('label')].find(l=>l.textContent==='Wrap long lines').querySelector('input').click()"
    );
    await wait('window.electronAPI.loadPreferences().then(p=>p.diffAppearance?.wrap === true)');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    await click('Diff appearance');
    assert.equal(
      await js(
        "[...document.querySelectorAll('label')].find(l=>l.textContent==='Wrap long lines').querySelector('input').checked"
      ),
      true
    );
    await click('Reset appearance');
    await wait('window.electronAPI.loadPreferences().then(p=>p.diffAppearance?.wrap === false)');
    await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");

    await click('Ask a question');
    await wait("!!document.querySelector('.review-chat-workspace > .chat-sheet')");
    assert.equal(await js("document.querySelector('.explanation-document').getBoundingClientRect().width > 350"), true);
    await capture('chat-dark');
    // Chat must preserve fenced code in both questions and answers, including fences without a language.
    await js(
      `void (window.electronAPI.sendSlideChat = async () => ${JSON.stringify('### Keep cleanup tied to completion\n\nAwaiting the worker keeps the queue slot occupied until the operation completes. Returning the promise directly would run cleanup too early.\n\n```ts\ntry {\n  return await worker.run(command);\n} finally {\n  slot.release();\n}\n```')})`
    );
    // The composer loads lazily when the chat opens; wait for it before typing.
    await wait("!!document.querySelector('.chat-sheet textarea')");
    await js(`(() => {
      const field = document.querySelector('.chat-sheet textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify('Why must cleanup wait?\n\n```\nreturn worker.run(command);\n```')});
      field.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await js('document.querySelector(\'.chat-sheet [aria-label="Send question"]\').click()');
    await wait("document.querySelectorAll('.chat-sheet pre code').length === 2");
    assert.equal(
      await js("document.querySelector('.chat-sheet pre code').textContent"),
      'return worker.run(command);\n',
      'An unlabelled code fence remains a real code block in the question'
    );
    assert.ok(await js("document.querySelectorAll('.chat-sheet pre code')[1].textContent.includes('slot.release();')"));
    await capture('chat-reading-dark');
    await js("document.documentElement.classList.remove('dark')");
    await capture('chat-reading-light');
    await js("document.documentElement.classList.add('dark')");
    await click('Close chat');
    await click('Open interactive explanation');
    await wait("!!document.querySelector('.review-tool-slot iframe')");
    assert.equal(await js("document.querySelector('.review-narrative').getBoundingClientRect().width > 250"), true);
    assert.equal(
      await js('Number(document.body.dataset.explainerCalls ?? 0)'),
      0,
      'Opening a saved interactive explanation does not generate it again'
    );
    await capture('exploration-dark');
    await click('Close interactive explanation');
    await js("document.documentElement.classList.remove('dark')");
    await capture('review-light');
    // A stack's submission target is explicit and independent of the displayed source PR.
    await js(`window.selectOption('[aria-label="PR for review submission"]', 'https://github.com/klang/engine/pull/122')`);
    await click('Review PR #122');
    await wait("!!document.querySelector('.submission-destination')");
    assert.equal(
      await js("document.querySelector('.submission-destination a').textContent.trim()"),
      'klang/engine'
    );
    assert.match(await js<string>("document.querySelector('.review-submit-header').textContent"), /Review PR #122/);
    assert.equal(
      await js("document.querySelector('.submission-destination a').getAttribute('href')"),
      'https://github.com/klang/engine/pull/122'
    );
    assert.ok(await js("document.querySelector('.review-file-group .source-attribution').textContent.includes('#121')"));
    await capture('submission-target-light');
    await js("document.documentElement.classList.add('dark')");
    window.setSize(800, 700);
    await laidOut();
    await capture('submission-target-dark-narrow');
    assert.ok(
      await js(
        "document.querySelector('[role=dialog]').scrollWidth <= document.querySelector('[role=dialog]').clientWidth"
      )
    );
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    window.setSize(1280, 800);
    await laidOut();
    await js("document.documentElement.classList.remove('dark')");
    // Unsaved topics offer generation; saved topics offer reopening.
    await js(`window.selectOption('[aria-label="Explanation section"]', '2')`);
    await wait(
      "document.querySelector('[data-explanation-section=\"2\"] .interactive-explanation-prompt')?.textContent.includes('Create interactive explanation')"
    );
    await click('Create interactive explanation');
    assert.equal(await js("!!document.querySelector('.review-tool-slot iframe')"), false);
    assert.equal(await js('Number(document.body.dataset.explainerCalls)'), 1);
    await wait(
      "document.querySelector('[data-explanation-section=\"2\"] .interactive-explanation-prompt')?.textContent.includes('Open interactive explanation')"
    );
    await js("document.querySelector('[data-explanation-section=\"2\"] .interactive-explanation-prompt button').click()");
    await wait("!!document.querySelector('.review-tool-slot iframe')");
    assert.equal(await js('Number(document.body.dataset.explainerCalls)'), 1);
    await click('Close interactive explanation');
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);

    window.setSize(1440, 900);

    await laidOut();
    await capture('review-large');
    window.setSize(800, 700);
    await laidOut();
    await wait('innerWidth <= 800');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    await wait("document.querySelector('.review-code').getBoundingClientRect().width > 600");
    assert.equal(await js("document.querySelector('.review-code').getBoundingClientRect().width > 600"), true);
    assert.equal(
      await js("[...document.querySelectorAll('[data-explanation-section=\"1\"] .review-file-group > .changes-file-header')].every(h=>h.scrollWidth <= h.clientWidth)"),
      true
    );
    await capture('review-narrow');
    await click('Open interactive explanation');
    await wait("!!document.querySelector('.review-tool-slot iframe')");
    assert.equal(
      await js("document.querySelector('.review-tool-slot iframe').getBoundingClientRect().width > 600"),
      true
    );
    await capture('exploration-narrow');
    await js("document.querySelector('.activity-trigger').click()");
    await wait("!!document.querySelector('.activity-drawer')");
    assert.equal(
      await js("document.querySelector('.activity-drawer').getBoundingClientRect().right <= innerWidth"),
      true
    );
    await capture('activity-narrow');
    await inspectActivity(window.webContents, 'review:ready');
    await click('Open guided review');
    await wait("!!document.querySelector('.workbench-review') && !document.querySelector('.activity-drawer')");

    await js("document.querySelector('.activity-trigger').click()");
    await inspectActivity(window.webContents, 'exploration:ready');
    await js(
      "[...document.querySelectorAll('.activity-actions button')].find(b=>b.textContent.trim()==='Open interactive explanation').click()"
    );
    await wait("!!document.querySelector('.review-tool-slot iframe') && !document.querySelector('.activity-drawer')");
    // Critique regressions: use realistic unavailable states and long cross-PR code.
    window.setSize(1280, 800);
    await laidOut();
    await loadWorkbenchPage(window, fixtureUrl + '?polish');
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await wait("document.querySelector('.saved-briefing')?.textContent.includes('Cancellation must release')");
    match(await js("document.querySelector('.briefing-status').textContent"), /Overall daily automatic briefing limit reached/);
    match(await js("document.querySelector('.saved-briefing').textContent"), /latest changes are not verified/);
    assert.equal(await js("[...document.querySelectorAll('button')].some(b=>b.textContent==='Open saved')"), false);
    await wait("document.querySelectorAll('.member-status-error').length === 3");
    await click('Retry status');
    await wait("document.querySelectorAll('.member-status-error').length === 0");
    // The member lines say what each row says: its checks in words, from the same signals.
    match(await js("document.querySelector('.stack-members').textContent"), /Open · .*check/i);
    await capture('fallback-light');

    await click('Manage briefings');
    await wait("!!document.querySelector('[role=tab]:not(.workspace-tab-select)[aria-selected=true]')");
    match(await js("document.querySelector('[role=tab]:not(.workspace-tab-select)[aria-selected=true]').textContent"), /Queue/);
    await js('document.querySelector(\'[aria-label="Automatic briefings"]\').click()');
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    await wait("document.querySelector('.briefing-status')?.textContent.includes('Automatic briefings are off')");
    await click('Manage briefings');
    await wait("!!document.querySelector('[role=tab]:not(.workspace-tab-select)[aria-selected=true]')");
    await wait("[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].some(b=>b.textContent==='Appearance')");
    await js(
      "[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(b=>b.textContent==='Appearance').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))"
    );
    await wait("document.querySelector('[role=tabpanel][data-state=active]')?.textContent.includes('Code font')");
    assert.deepEqual(
      await js("[...document.querySelectorAll('[role=tabpanel][data-state=active] [data-slot=combobox-trigger]')].map(control => control.getAttribute('aria-label'))"),
      ['Code font', 'Code theme', 'Syntax highlighting']
    );
    match(await js("document.querySelector('[role=tabpanel][data-state=active]').textContent"), /Light/);
    window.setSize(800, 700);
    await laidOut();
    await capture('settings-appearance-narrow');
    await js(
      "[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(b=>b.textContent.includes('Queue')).dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))"
    );
    await wait("document.querySelector('[role=tab]:not(.workspace-tab-select)[aria-selected=true]')?.textContent.includes('Queue')");
    await capture('settings-queue-narrow');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    await wait("!document.querySelector('[role=dialog]')");
    window.setSize(1280, 800);
    await laidOut();

    // Native keyboard events verify focus, selection, typing, and activation together.
    // Each key is followed by a wait on its result.
    const press = (keyCode: string) => {
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    };
    await js("document.querySelector('.queue-row-main[aria-pressed=true]').focus()");
    press('Down');
    await wait("/Add trace context/.test(document.querySelector('.briefing-panel h2')?.textContent ?? '')");
    assert.equal(await js("document.activeElement?.getAttribute('aria-pressed')"), 'true');
    press('Up');
    await wait("/Introduce a bounded/.test(document.querySelector('.briefing-panel h2')?.textContent ?? '')");
    press('/');
    await expectValue("document.activeElement?.getAttribute('aria-label')", 'Search PRs and stacks');
    await window.webContents.insertText('queue');
    assert.equal(await js('document.querySelector(\'[aria-label="Search PRs and stacks"]\').value'), 'queue');
    press('Down');
    await expectValue("document.activeElement?.getAttribute('aria-pressed')", 'true');
    press('Enter');
    await wait("!!document.querySelector('.stack-overview')");
    // The topics' files read as their saved hunks say, with 80 unchanged lines below, so Show all reveals the file
    // itself. The fixture's generic contents do not match these hunks: the file would be refreshed as stale, and what
    // Show all reveals would depend on how far that refresh got when the check looks.
    await js(`(async()=>{const tail=['// Dispatch context 1','// Dispatch context 2',...Array.from({length:80},(_,i)=>'export const limit'+i+' = '+i+';')];
      const after=['// Preserve producer order.','export async function dispatch(command) {','  const slot = await queue.acquire();','  try {','    return await worker.run(command);','  } finally {','    slot.release();','  }','}',...tail];
      const before=[after[0],after[1],'  return worker.run(command);','}',...tail];
      const text=lines=>lines.join('\\n')+'\\n';const topic=p=>/src\\/(command-queue|batch-scheduler)\\.ts$/.test(p);
      const read=window.electronAPI.getPrChangeFile,readAfter=window.electronAPI.getPrChangeFileAfter;
      window.electronAPI.getPrChangeFile=(r,...rest)=>topic(r.path)?Promise.resolve({before:{kind:'text',content:text(before)},after:{kind:'text',content:text(after)}}):read(r,...rest);
      window.electronAPI.getPrChangeFileAfter=(r,...rest)=>topic(r.path)?Promise.resolve({kind:'text',content:text(after)}):readAfter(r,...rest);
      // Contents read before this point are the generic ones.
      (await import('/lib/inspection-cache.ts')).inspectionFiles.clear()})()`);
    await js("(()=>{const tab=[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(t=>t.textContent==='Explanation');tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));tab.click()})()");
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await wait("document.querySelectorAll('[data-explanation-section=\"1\"] .review-file-group > .changes-file-header').length === 2");
    assert.equal(
      await js("document.querySelector('.staleBanner-unknown')"),
      null,
      'Embedded explanations use the PR workspace status instead of duplicating the standalone freshness banner'
    );
    await js("document.documentElement.classList.add('dark')");
    await wait("!!document.querySelector('.review-diff .diff-gap[data-gap]')");
    await js(
      "[...document.querySelectorAll('.review-diff .diff-gap button')].filter(b=>['Show all','Show'].includes(b.textContent.trim())).forEach(b=>b.click())"
    );
    await wait("document.querySelector('diffs-container')?.shadowRoot?.querySelectorAll('[data-line]').length > 60").catch(async (error: unknown) => {
      console.log('Topic reveal, timed out:', JSON.stringify(await js(`(async()=>({groups:[...document.querySelectorAll('.review-file-group')].map(g=>({path:g.dataset.filePath,
        bars:[...g.querySelectorAll('.diff-gap')].map(b=>b.textContent.trim().slice(0,80)),lines:[...g.querySelectorAll('diffs-container')].map(c=>c.shadowRoot?.querySelectorAll('[data-line]').length),
        text:[...g.querySelectorAll('diffs-container')].map(c=>[...(c.shadowRoot?.querySelectorAll('[data-line]')??[])].map(l=>l.textContent).join('|'))})),
        stale:(await import('/lib/use-stale-diff-refresh.ts')).staleDiffRefresh.stats()}))()`)));
      throw error;
    });
    await js("(()=>{const pane=document.querySelector('.explanation-document');const header=document.querySelector('.review-file-group > .changes-file-header');pane.scrollTop+=header.getBoundingClientRect().top-pane.getBoundingClientRect().top+100})()");
    // The header pins once the scroll has been laid out; wait for that, not for a guessed delay.
    await wait(
      "(()=>{const pane=document.querySelector('.explanation-document');const header=document.querySelector('.review-file-group > .changes-file-header');return Math.abs(header.getBoundingClientRect().top-pane.getBoundingClientRect().top)<2})()",
      "(()=>{const pane=document.querySelector('.explanation-document');const header=document.querySelector('.review-file-group > .changes-file-header');return {offset:header.getBoundingClientRect().top-pane.getBoundingClientRect().top,top:pane.scrollTop,max:pane.scrollHeight-pane.clientHeight}})()"
    );
    const sticky = await js<{ offset: number; text: string }>(`(() => {
      const pane = document.querySelector('.explanation-document');
      const header = document.querySelector('.review-file-group > .changes-file-header');
      return { offset: header.getBoundingClientRect().top - pane.getBoundingClientRect().top, text: header.textContent, top: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight, group: header.parentElement.getBoundingClientRect().bottom - pane.getBoundingClientRect().top };
    })()`);
    assert.ok(Math.abs(sticky.offset) < 2, `Source header must stay pinned during diff scroll: ${JSON.stringify({ ...sticky, text: undefined })}`);
    // The stack PR sits above the header, as in Changes' stack view; the topic's summary reads below it. Only the
    // code-tier header pins, so the hunk headers pinned under it keep the code in view.
    assert.equal(await js("document.querySelector('.review-file-group > .changes-file-context .source-attribution .entity-badge')?.textContent"), '#121');
    assert.match(sticky.text, /command-queue.ts/);
    assert.match(await js<string>("document.querySelector('.review-file-group > .review-file-notes').textContent"), /Limits pending commands/);
    assert.equal(
      await js("document.querySelectorAll('[data-explanation-section=\"1\"] .review-file-group')[1].querySelector('.review-file-summary') === null"),
      true
    );
    const commentColors = await js<{ foreground: string; background: string }>(`(() => {
      const root=document.querySelector('diffs-container').shadowRoot;
      const comment=[...root.querySelectorAll('[data-code] span')].find(el=>el.childElementCount===0&&el.textContent.includes('Preserve producer'));
      if(!comment) throw Error('Missing highlighted comment');
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
      const ctx=canvas.getContext('2d');
      const hex=color=>{ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return '#'+[...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join('')};
      return {foreground:hex(getComputedStyle(comment).color),background:hex(getComputedStyle(comment.closest('[data-line]')).backgroundColor)};
    })()`);
    assert.ok(contrastRatio(commentColors.foreground, commentColors.background) >= 4.5, 'Rendered code comments remain readable');
    await capture('sticky-source-dark');
    await js(`(() => {
      const pane = document.querySelector('.explanation-document');
      const next = document.querySelectorAll('[data-explanation-section="1"] .review-file-group > .changes-file-header')[1];
      pane.scrollTop += next.getBoundingClientRect().top - pane.getBoundingClientRect().top + 100;
    })()`);
    // Pinned source must follow the next stack member, once the scroll has been laid out.
    await wait(`(() => {
      const pane = document.querySelector('.explanation-document');
      const header = document.querySelectorAll('[data-explanation-section="1"] .review-file-group > .changes-file-header')[1];
      return Math.abs(header.getBoundingClientRect().top - pane.getBoundingClientRect().top) < 2 && header.parentElement.querySelector('.source-attribution .entity-badge')?.textContent === '#122';
    })()`);

    await capture('sticky-next-source-dark');
    window.setSize(800, 700);
    await laidOut();
    await capture('review-polished-narrow');
    assert.equal(await js("!!document.querySelector('.review-bottom-nav')"), false);
    assert.equal(await js("document.querySelector('.explanation-reading-toolbar').getBoundingClientRect().right<=innerWidth"), true);
    // First use: optional setup, terminology, recovery, and a real review entry point.
    window.setSize(1280, 800);
    await laidOut();
    await loadWorkbenchPage(window, fixtureUrl + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect')");
    if (await js("!!document.querySelector('.github-auth-dialog')")) {
      await click('Continue with local reviews');
      await wait("!document.querySelector('.github-auth-dialog')");
    }
    await wait("document.querySelector('.getting-started')?.textContent.includes('was not found')");
    assert.equal(await js("document.querySelectorAll('.queue-empty').length"), 0, 'First use has one starting point');
    await capture('onboarding-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('onboarding-dark');
    await js("document.querySelector('.getting-started-setup summary').click()");
    await click('AI setup');
    await wait("!!document.querySelector('#ai-setup-title')");
    assert.equal(await js("document.querySelector('[data-state=active][role=tab]:not(.workspace-tab-select)').textContent"), 'Integrations');
    await js("void (window.electronAPI.checkCliInstalled = () => Promise.reject(new Error('fixture check failed')))");
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    await wait("document.querySelector('.getting-started')?.textContent.includes('Could not check')");
    await js(
      "void (window.electronAPI.checkCliInstalled = () => Promise.resolve({installed:true,resolvedPath:'/fixture/claude'}))"
    );
    await click('Check again');
    await wait("document.querySelector('.getting-started')?.textContent.includes('found. Make sure')");
    await js('document.querySelector(\'[aria-label="Dismiss getting started"]\').click()');
    await wait("!document.querySelector('.getting-started')");
    // Dismissing saves the preference asynchronously; the reopen below must find it saved.
    await expectValue('window.electronAPI.loadPreferences().then(p=>p.firstRunSeen)', true, 'Dismissal is saved');
    await loadWorkbenchPage(window, fixtureUrl + '?onboarding');
    await wait("!!document.querySelector('.workbench-connect')");
    if (await js("!!document.querySelector('.github-auth-dialog')")) {
      await click('Continue with local reviews');
      await wait("!document.querySelector('.github-auth-dialog')");
    }
    await wait("!!document.querySelector('.workbench-connect')");
    assert.equal(await js("!!document.querySelector('.getting-started')"), false, 'Dismissal persists on reopening');
    await js(chooseWorkspaceMenuItem('[aria-label="Help and terminology"]'));
    await wait("!!document.querySelector('.workbench-help')");
    await js("[...document.querySelectorAll('.workbench-help summary')].find(s=>s.textContent === 'Stack').click()");
    await capture('help-light');
    assert.ok(
      await js("document.querySelector('.workbench-help').textContent.includes('Starting one does not submit')")
    );
    await js(
      "document.querySelector('.workbench-help button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('.workbench-help')");
    // Help opens from the app menu, so closing it returns focus to that menu's button.
    await wait(
      "document.activeElement?.classList.contains('workspace-menu-trigger')",
      "document.activeElement?.outerHTML.slice(0,300)"
    );
    await js(chooseWorkspaceMenuItem('[aria-label="Help and terminology"]'));
    await click('Run setup again');
    await wait("!!document.querySelector('.setup-dialog') && !document.querySelector('.workbench-help')");
    await js("document.querySelector('.setup-choice input').click()");
    await click('Next');
    await click('Connect GitHub');
    await wait("!!document.querySelector('.github-auth-dialog')");
    await js("(async()=>{window.setupBeforeConnect = structuredClone((await window.electronAPI.loadOnboarding()).draft)})()");
    await click('Sign in through browser');
    await wait("document.querySelector('.setup-connected')?.textContent.includes('oddur') && !document.querySelector('.github-auth-dialog')");
    assert.deepEqual(normalizeSetup(await js("window.electronAPI.loadOnboarding().then(state=>state.draft)")), normalizeSetup(await js('window.setupBeforeConnect')), 'Signing in preserves the in-progress setup choices');
    await click('Finish later');
    await wait("!document.querySelector('.setup-dialog') && !document.querySelector('.workbench-connect')");
    await js(`(() => {
      const input = document.querySelector('[aria-label="Search PRs and stacks"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'absent');
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await wait("document.body.textContent.includes('No PRs match these filters')");
    // Fail the debounced filter save too: retry must recover pending filters,
    // not leave every later queue response blocked by the unsaved change.
    await js('void (window.fixtureQueue = window.electronAPI.workbenchQueue)');
    await js("void (window.electronAPI.workbenchQueue = () => Promise.reject(new Error('Fixture network failure')))");
    await js('void (window.failedFilterSaves = 0)');
    await js('void (window.fixtureSetFilters = window.electronAPI.workbenchSetFilters)');
    await js('void (window.electronAPI.workbenchSetFilters = async (...args) => { try { return await window.fixtureSetFilters(...args); } catch (e) { window.failedFilterSaves++; throw e; } })');
    await click('Clear filters');
    await wait("document.querySelector('[aria-label=\"Search PRs and stacks\"]').value === ''");
    await wait("document.body.textContent.includes('Could not save queue filters')");
    await js('document.querySelector(\'[aria-label="Saved reviews"]\').click()');
    await wait("document.body.textContent.includes('No saved reviews yet')");
    await js('void (window.previousFailedSaves = window.failedFilterSaves)');
    await js('document.querySelector(\'[aria-label="Review queue"]\').click()');
    await wait('window.failedFilterSaves > window.previousFailedSaves');
    await js('document.querySelector(\'[aria-label="Refresh queue"]\').click()');
    await wait("document.body.textContent.includes('Queue could not be loaded')");
    await js('void (window.electronAPI.workbenchQueue = window.fixtureQueue)');
    await click('Retry queue');
    await wait("!document.body.textContent.includes('Queue could not be loaded')");
    await js('document.querySelector(\'[aria-label="Dismiss error"]\').click()');
    window.setSize(800, 700);
    await laidOut();
    await js("document.documentElement.classList.add('dark')");
    await capture('onboarding-narrow-dark');
    await js(chooseWorkspaceMenuItem('[aria-label="Help and terminology"]'));
    await wait("!!document.querySelector('.workbench-help')");
    await capture('help-narrow-dark');
    // The help popover places itself after a resize or a zoom: wait for it to settle inside the window. A timeout
    // prints where it is, the window, and the avatar it hangs from (CI-only on macOS, #689).
    const helpDump = "JSON.stringify({help:(r=>r&&{left:r.left,right:r.right,bottom:r.bottom})(document.querySelector('.workbench-help')?.getBoundingClientRect()),innerWidth,innerHeight,"
      + "avatar:(r=>r&&{left:r.left,right:r.right})([...document.querySelectorAll('.workspace-menu-trigger')].find(b=>b.checkVisibility())?.getBoundingClientRect()),titlebar:document.querySelector('.app-titlebar')?.scrollWidth,doc:document.documentElement.scrollWidth})";
    await wait("(r=>!!r&&r.right<=innerWidth)(document.querySelector('.workbench-help')?.getBoundingClientRect())", helpDump);
    await wait("(r=>!!r&&r.bottom<=innerHeight)(document.querySelector('.workbench-help')?.getBoundingClientRect())", helpDump);
    // At 200% zoom, help remains bounded and internally scrollable.
    window.webContents.setZoomFactor(2);
    await laidOut();
    await capture('help-zoom');
    assert.ok(await js("[...document.querySelectorAll('.app-titlebar button')].filter(b=>b.checkVisibility()).every(b=>b.getBoundingClientRect().right<=innerWidth)"), 'Header controls remain reachable at 200% zoom');
    await wait("(r=>!!r&&r.right<=innerWidth)(document.querySelector('.workbench-help')?.getBoundingClientRect())", helpDump);
    await wait("(r=>!!r&&r.bottom<=innerHeight)(document.querySelector('.workbench-help')?.getBoundingClientRect())", helpDump);
    window.webContents.setZoomFactor(1);
    await laidOut();
    await js('document.querySelector(\'[aria-label="Close help"]\').click()');
    await js(
      "void (window.electronAPI.checkCliInstalled = () => Promise.resolve({installed:true,resolvedPath:'/fixture/claude'}))"
    );
    await click('Open PR by URL');
    await wait('!!document.querySelector(\'[aria-label="Pull request URL"]\')');
    await js(`(() => {
      const input = document.querySelector('[aria-label="Pull request URL"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'https://github.com/klang/engine/pull/120');
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await click('Open this PR');
    await wait("!!document.querySelector('.pr-summary-page')");
    await js("(()=>{const tab=[...document.querySelectorAll('[role=tab]:not(.workspace-tab-select)')].find(tab => tab.textContent === 'Explanation');tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));tab.click()})()");
    await wait("!!document.querySelector('.explanation-empty')");
    await wait("!!document.querySelector('.explanation-setup-inline .explanation-setup-footer')");
    await js("[...document.querySelectorAll('.explanation-setup-inline button')].find(b=>b.textContent.trim()==='Generate explanation').click()");
    await wait('window.electronAPI.loadPreferences().then(p => p.firstRunSeen)');
    await clickControl(window.webContents, 'queue');
    await wait("document.querySelectorAll('.queue-item').length === 7 && !document.querySelector('.getting-started')");
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await wait("!!document.querySelector('.briefing-panel')");
    await clickControl(window.webContents, 'openExplanation');
    await wait("!!document.querySelector('.workbench-review')");
    await js(chooseWorkspaceMenuItem('[aria-label="Help and terminology"]'));
    await wait("!!document.querySelector('.workbench-help')");
    assert.ok(await js("document.querySelector('.workbench-help').textContent.includes('Source PR')"));
    await js('document.querySelector(\'[aria-label="Close help"]\').click()');
    await js(`(() => {
      window.githubTask = { id: 'github:fixture', kind: 'github', title: 'Updating GitHub information',
        detail: 'Updating pull request details', status: 'running',
        progress: {completed: 3, total: 8, unit: 'PRs'}, updatedAt: new Date().toISOString(), canCancel: false, canRetry: false };
      window.electronAPI.listActivity = () => Promise.resolve([window.githubTask]);
      window.githubActions = [];
      window.electronAPI.activityAction = (id, action) => {
        window.githubActions.push({id, action});
        return Promise.resolve();
      };
    })()`);
    // A GitHub refresh alone never raises the capsule; the keyboard shortcut still opens Activity.
    await js("(document.querySelector('.activity-trigger')?.click() ?? window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',shiftKey:true,metaKey:window.electronAPI.platform==='darwin',ctrlKey:window.electronAPI.platform!=='darwin'})))");
    await wait("document.querySelector('.activity-task')?.textContent.includes('Updating GitHub information')");
    assert.equal(
      await js("document.querySelector('.activity-list [role=progressbar]').getAttribute('aria-valuetext')"),
      '3 of 8 PRs complete'
    );
    assert.equal(await js("document.querySelectorAll('.activity-actions button:not(.activity-dismiss)').length"), 0);
    await js("document.documentElement.classList.remove('dark')");
    await capture('github-activity-light');
    window.setSize(1024, 700);
    await laidOut();
    await js("document.documentElement.classList.add('dark')");
    await capture('github-activity-dark-narrow');
    await js(
      "void (window.githubTask = Object.assign({}, window.githubTask, {status: 'completed', detail: 'Updated with warnings — your queue may be incomplete', progress: undefined, warnings: ['Could not check which PRs depend on others in owner/repo. Showing saved relationships.'], canRetry: true}))"
    );
    await wait("document.querySelector('.activity-summary')?.textContent.includes('1 with warnings')");
    assert.equal(await js("document.querySelector('.activity-summary').textContent.includes('ready')"), false);
    await js("document.querySelector('.activity-failure summary').click()");
    await capture('github-activity-warning-dark');
    await click('Retry');
    assert.deepEqual(await js('window.githubActions'), [{ id: 'github:fixture', action: 'retry' }]);
    await js(
      "void (window.githubTask = Object.assign({}, window.githubTask, {status: 'completed', detail: 'GitHub information updated', warnings: [], canRetry: false}))"
    );
    await wait("document.querySelector('.activity-summary')?.textContent.includes('GitHub updated')");
    assert.equal(await js("document.querySelectorAll('.activity-actions button:not(.activity-dismiss)').length"), 0);
    assert.ok(await js("document.querySelector('.activity-task').textContent.includes('GitHub information updated')"));
    await js(
      "void (window.githubTask = Object.assign({}, window.githubTask, {status: 'paused', detail: 'GitHub’s API limit was reached. GitHub requests can resume after 11:17 PM. Updates will resume automatically while the queue is open.', canRetry: false, canCancel: false}))"
    );
    await wait("document.querySelector('.activity-summary')?.textContent.includes('1 paused')");
    assert.equal(await js("document.querySelectorAll('.activity-actions button:not(.activity-dismiss)').length"), 0);
    assert.ok(
      await js("document.querySelector('.activity-task-status').textContent.includes('resume after 11:17 PM')")
    );
    assert.ok(await js("!!document.querySelector('.workbench-review')"));
    await capture('github-backoff-dark');
    await js("document.documentElement.classList.remove('dark')");
    await capture('github-backoff-light');
    await loadWorkbenchPage(window, fixtureUrl + '?filters');
    window.setSize(1280, 800);
    await laidOut();
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await js("document.querySelector('.queue-filter-toggle').click()");
    const selectFilter = async (label: string, value: string) => {
      await js(`(async () => {
        const label = [...document.querySelectorAll('.queue-filter-panel label')].find(l=>l.textContent.startsWith(${JSON.stringify(label)}));
        const control = label.querySelector('select, [data-slot=combobox-trigger]');
        await window.selectOption('#' + CSS.escape(control.id), ${JSON.stringify(value)});
      })()`);
    };
    await selectFilter('PR status', 'draft');
    await wait("document.querySelectorAll('.queue-item').length === 1");
    await selectFilter('PR created', '30');
    await wait("document.body.textContent.includes('No PRs match these filters')");
    await selectFilter('PR created', '0');
    await selectFilter('PR last updated', '7');
    await wait("document.querySelectorAll('.queue-item').length === 1");
    await selectFilter('Author', 'sam');
    await wait("document.body.textContent.includes('No PRs match these filters')");
    await selectFilter('Author', 'lena');
    await js("window.selectLabels(['bug'])");
    await wait("document.querySelectorAll('.queue-item').length === 1");
    await wait("window.electronAPI.workbenchQueue().then(q=>q.filters.author==='lena' && q.filters.labels.names.includes('bug'))");
    await capture('queue-filters-light');
    await js("document.querySelector('.queue-filter-help').open = true");
    await capture('queue-filter-help');
    await js("document.querySelector('.queue-filter-help').open = false");

    window.setSize(1024, 700);

    await laidOut();
    await js("document.documentElement.classList.add('dark')");
    await capture('queue-filters-dark-laptop');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    await reloadWorkbenchPage(window, "document.querySelectorAll('.queue-item').length === 1 && document.querySelector('.queue-filter-toggle').textContent.includes('(4)')");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('Automatically brief', 'all');
    await wait("window.electronAPI.workbenchQueue().then(q=>q.filters.briefingScope==='all')");
    await js('document.querySelector(\'[aria-label="Close filters"]\').click()');
    await click('Clear filters');
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('PRs or stacks', 'stack');
    await selectFilter('Author', 'maya');
    await wait("document.querySelectorAll('.queue-item').length === 1");
    await js(
      "document.querySelector('.queue-filter-popover').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))"
    );
    await wait("!document.querySelector('.queue-filter-popover')");
    assert.equal(await js("document.activeElement === document.querySelector('.queue-filter-toggle')"), true);
    await js("document.querySelector('.queue-disclosure').click()");
    assert.equal(await js("document.querySelectorAll('.queue-member').length"), 3);
    await capture('queue-filters-stack');
    await loadWorkbenchPage(window, fixtureUrl + '?mine');
    window.setSize(1280, 800);
    await laidOut();
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('Show', 'mine');
    await wait("document.querySelectorAll('.queue-item').length === 3");
    await wait("window.electronAPI.workbenchQueue().then(q=>q.filters.involvement==='mine')");
    assert.equal(await js("document.querySelector('.queue-filter-chip').textContent.includes('Involving me')"), true);
    await capture('queue-mine-light');
    window.setSize(1024, 700);
    await laidOut();
    await js("document.documentElement.classList.add('dark')");
    await capture('queue-mine-dark-laptop');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    window.setSize(800, 700);
    await laidOut();
    await capture('queue-mine-dark-narrow');
    window.webContents.setZoomFactor(2);
    await laidOut();
    await capture('queue-filters-zoom');
    assert.equal(
      await js(
        "document.querySelector('.queue-filter-popover').scrollWidth <= document.querySelector('.queue-filter-popover').clientWidth + 1"
      ),
      true
    );
    window.webContents.setZoomFactor(1);
    await laidOut();
    assert.equal(
      await js(
        "document.querySelector('.queue-filter-popover').scrollWidth <= document.querySelector('.queue-filter-popover').clientWidth"
      ),
      true
    );
    await reloadWorkbenchPage(window, "document.querySelectorAll('.queue-item').length === 3");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('Show', 'all');
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await loadWorkbenchPage(window, fixtureUrl + '?labels');
    window.setSize(1280, 800);
    await laidOut();
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await js("document.querySelector('.queue-disclosure:not(:disabled)').click()");
    await wait("document.querySelectorAll('.queue-member').length === 3");
    assert.equal(await js("document.querySelector('.pr-label-more [aria-hidden]').textContent"), '+2');
    assert.equal(
      await js(
        "Array.from(document.querySelectorAll('.queue-member')[0].querySelectorAll('.pr-label')).map(l=>l.textContent).join(',')"
      ),
      'bug,needs-review');
    assert.equal(
      await js(
        "Array.from(document.querySelectorAll('.queue-member')[2].querySelectorAll('.pr-label')).map(l=>l.textContent).join(',')"
      ),
      'legacy-label'
    );
    assert.ok(
      await js(
        "document.querySelector('.queue-row .queue-meta .pr-label[title*=\"Something is not working\"]').title.includes('#120')"
      )
    );
    await js(
      "document.querySelector('.queue-disclosure:not(:disabled)').closest('.queue-item').querySelector('.queue-row-main').click()"
    );
    await wait("!!document.querySelector('.briefing-panel .pr-label')");
    const badgeContrast = async () => {
      assert.equal(
        await js(`Array.from(document.querySelectorAll('.pr-label')).every(label => {
        const style = getComputedStyle(label);
        const lum = color => color.match(/[0-9.]+/g).slice(0,3).map(Number).map(c => { c /= 255; return c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4; }).reduce((s,c,i) => s+c*[.2126,.7152,.0722][i],0);
        let surface=label;
        while(surface.parentElement && getComputedStyle(surface).backgroundColor==='rgba(0, 0, 0, 0)') surface=surface.parentElement;
        const a=lum(style.color), b=lum(getComputedStyle(surface).backgroundColor);
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05) >= 4.5;
      })`),
        true
      );
    };
    await badgeContrast();
    await capture('pr-labels-light');
    window.setSize(1024, 700);
    await laidOut();
    await js("document.documentElement.classList.add('dark')");
    await badgeContrast();
    await capture('pr-labels-dark-laptop');
    window.setSize(800, 700);
    await laidOut();
    await capture('pr-labels-dark-narrow');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    await loadWorkbenchPage(window, fixtureUrl + '?views');
    window.setSize(1280, 800);
    await laidOut();
    await wait("document.querySelectorAll('.queue-item').length === 7");
    const enterViewName = async (name: string) => {
      await js(`(() => { const input = document.querySelector('.view-name-form input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(name)});
        input.dispatchEvent(new Event('input', {bubbles:true})); })()`);
      await js("document.querySelector('.view-name-form').requestSubmit()");
      await wait("!document.querySelector('.view-name-form')");
    };
    const pickView = async (name: string) => {
      await js(
        `Array.from(document.querySelectorAll('.saved-view-link')).find(b=>b.querySelector('.saved-view-name').textContent===${JSON.stringify(name)}).click()`
      );
      await wait(`document.querySelector('.queue-toolbar h1').textContent === ${JSON.stringify(name)}`);
    };
    const manageView = async (name: string, action: string) => {
      if (await js("!!document.querySelector('.sidebar-views-trigger') && !document.querySelector('.sidebar-views-popup')")) {
        await js("document.querySelector('.sidebar-views-trigger').click()");
        await wait("!!document.querySelector('.sidebar-views-popup .saved-view-link')");
      }
      // The observer records a menu that opened and closed again before the wait read it.
      await js(
        `(() => { const trigger = document.querySelector('[aria-label="Manage '+${JSON.stringify(name)}+'"]'); window.__manageTrigger = trigger; window.__manageMenuSeen = false;
          window.__manageObserver?.disconnect();
          window.__manageObserver = new MutationObserver(() => { if (document.querySelector('[role=menu]')) window.__manageMenuSeen = true; });
          window.__manageObserver.observe(document.body, {childList:true, subtree:true});
          trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true})); })()`
      );
      await wait(
        "!!document.querySelector('[role=menu]')",
        `(() => { const t = window.__manageTrigger, r = t?.getBoundingClientRect(), at = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return JSON.stringify({manageMenu: {connected: t?.isConnected, rect: r && [r.x, r.y, r.width, r.height], expanded: t?.getAttribute('aria-expanded'),
            atPoint: at?.outerHTML.slice(0, 160), menuSeen: window.__manageMenuSeen, focus: document.activeElement?.outerHTML.slice(0, 160)}}); })()`
      );
      await js('window.__manageObserver.disconnect()');
      await js(
        `Array.from(document.querySelectorAll('[role=menuitem]')).find(b=>b.textContent===${JSON.stringify(action)}).click()`
      );
    };
    await click('Save view…');
    await enterViewName('All work');
    await wait("document.querySelector('.queue-toolbar h1').textContent === 'All work'");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('Author', 'lena');
    await js('document.querySelector(\'[aria-label="Close filters"]\').click()');
    await wait("!!document.querySelector('.view-modified') && document.querySelectorAll('.queue-item').length === 2");
    assert.equal(await js("document.querySelector('.saved-view-count').textContent"), '7');
    await click('Save as new view…');
    await enterViewName('Lena');
    await pickView('All work');
    await wait("!!document.querySelector('.view-modified') && document.querySelectorAll('.queue-item').length === 2");
    await click('Restore saved filters');
    await wait("!document.querySelector('.view-modified') && document.querySelectorAll('.queue-item').length === 7");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('Author', 'sam');
    await js('document.querySelector(\'[aria-label="Close filters"]\').click()');
    await click('Save changes');
    await wait(
      "!document.querySelector('.view-modified') && document.querySelector('.saved-view-count').textContent === '2'"
    );
    await manageView('Lena', 'Rename');
    await enterViewName('Lena PRs');
    await manageView('All work', 'Duplicate');
    await wait("document.querySelectorAll('.saved-view-row').length === 3");
    await wait("document.querySelector('.queue-toolbar h1').textContent === 'All work copy'");
    await js(`(() => { window.viewDragData = new DataTransfer();
      document.querySelectorAll('.saved-view-drag')[2].dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer:window.viewDragData})); })()`);
    await js(
      "document.querySelectorAll('.saved-view-row')[0].dispatchEvent(new DragEvent('drop', {bubbles:true, dataTransfer:window.viewDragData}))"
    );
    await wait("document.querySelector('.saved-view-name').textContent === 'All work copy'");
    await manageView('All work copy', 'Move down');
    await wait("document.querySelectorAll('.saved-view-name')[1].textContent === 'All work copy'");
    await js("document.querySelector('.queue-filter-toggle').click()");
    await selectFilter('Author', 'owen');
    await js('document.querySelector(\'[aria-label="Close filters"]\').click()');
    await pickView('Lena PRs');
    await pickView('All work copy');
    await wait("!!document.querySelector('.view-modified')");
    await wait("window.electronAPI.workbenchQueue().then(q=>q.filters.author==='owen')");
    await reloadWorkbenchPage(window, "document.querySelector('.queue-toolbar h1')?.textContent === 'All work copy' && !!document.querySelector('.view-modified')");
    await capture('saved-views-light');
    window.setSize(1024, 700);
    await laidOut();
    await js("document.documentElement.classList.add('dark')");
    await capture('saved-views-dark-laptop');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    window.setSize(800, 700);
    await laidOut();
    await capture('saved-views-dark-narrow');
    assert.ok(await js("document.querySelector('.queue-search').getBoundingClientRect().width >= 160"));
    await manageView('Lena PRs', 'Rename');
    await wait("!!document.querySelector('.view-name-form input')");
    await capture('saved-views-rename-narrow');
    assert.equal(
      await js(
        '(() => { const r = document.querySelector(\'[aria-label="Rename saved view"]\').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()'
      ),
      true
    );
    await click('Cancel');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    await manageView('All work copy', 'Delete view');
    await wait(
      "document.querySelectorAll('.saved-view-row').length === 2 && document.querySelectorAll('.queue-item').length === 7"
    );
    await loadWorkbenchPage(window, fixtureUrl + '?stacks');
    await wait("document.querySelectorAll('.queue-item').length === 7");
    const navigate = async (name: string) => {
      await js(
        `Array.from(document.querySelectorAll('.workbench-sidebar button')).find(b=>b.querySelector('span')?.textContent===${JSON.stringify(name)}).click()`
      );
    };
    // To review is a view of the Review queue (#690), chosen above its rows; Stacks is still a sidebar entry.
    await js("document.querySelector('.queue-views [data-queue-view=requested]').click()");
    await wait("document.querySelector('.queue-views [data-queue-view=requested]')?.getAttribute('aria-pressed')==='true'");
    await navigate('Stacks');
    await wait("document.querySelectorAll('.queue-item').length === 3");
    // Group by None is one flat list in sort order: no section headings (#690).
    assert.equal(await js("document.querySelectorAll('.queue-section-title').length"), 0);
    assert.equal(await js("document.body.textContent.includes('Other PRs depend on this')"), false);
    await wait("window.electronAPI.workbenchQueue().then(q=>q.filters.kind==='stack' && q.filters.attention==='all')");
    await capture('stacks-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('stacks-dark');
    await reloadWorkbenchPage(window, "document.querySelector('.queue-toolbar h1')?.textContent === 'Stacks' && document.querySelectorAll('.queue-item').length === 3");
    await navigate('Review queue');
    await wait("document.querySelectorAll('.queue-item').length === 7");
    window.webContents.setZoomFactor(1.25);
    await laidOut();
    await capture('typeset-zoom-light');
    assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
    window.webContents.setZoomFactor(1);
    await laidOut();
    // Background generation never replaces the current review. Completion toasts
    // remain actionable after navigation and open the exact saved topic.
    window.setSize(1280, 800);
    await laidOut();
    // From the next document on, the page's intervals are recorded, so the checks below run the Activity drawer's
    // 2 s poll themselves instead of sleeping through it.
    // Scripts for new documents run only while the Page domain is enabled.
    await window.webContents.debugger.sendCommand('Page.enable');
    await window.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: timerProbeSource,
    });
    /** Runs every interval due within 2.2 s (the drawer's poll among them), and waits until its read was applied. */
    const pollActivity = async () => {
      const before = await js<number>('window.activityReads');
      const ran = await js<{ kind: string; ms: number }[]>('window.__timerProbe.run(2200)');
      assert.ok(ran.some((r) => r.kind === 'interval' && r.ms === 2000), `The activity poll (ActivityDrawer's 2 s interval) ran: ${JSON.stringify(ran)}`);
      await wait(`window.activityReads>${before}`);
      await afterQueuedTasks();
    };
    await loadWorkbenchPage(window, fixtureUrl + '?notifications');
    await wait("document.querySelectorAll('.queue-item').length === 7");
    await wait("document.querySelector('.activity-capsule')?.getAttribute('aria-label')?.includes('2 running')");
    assert.equal(await js("document.querySelectorAll('[data-slot=toast]').length"), 0, 'No historical ready toasts');
    await js(`(async () => {
      const review = await window.electronAPI.loadReview('workbench-review');
      const artifact = review.slides[0].explainer;
      delete review.slides[0].explainer;
      const tasks = [];
      window.activityReads = 0;
      window.electronAPI.listActivity = async () => { window.activityReads++; return structuredClone(tasks); };
      window.electronAPI.generateExplainer = (req) => {
        document.body.dataset.explainerCalls = String(Number(document.body.dataset.explainerCalls ?? 0) + 1);
        const task = {id:'exploration:notification',kind:'exploration',title:review.prTitle,detail:'Generating the example',reviewId:req.reviewId,slideId:req.slideId,status:'running',updatedAt:new Date().toISOString(),canCancel:true,canRetry:false};
        tasks.push(task);
        return new Promise(resolve => {
          window.finishExploration = () => {
            review.slides.find(s=>s.id===req.slideId).explainer = artifact;
            Object.assign(task,{status:'completed',detail:'Bound work before it reaches the worker',canCancel:false,updatedAt:new Date().toISOString()});
            resolve(artifact);
          };
        });
      };
      // "Explanation ready" is routed by main: with the window focused it arrives as one toast, never also as a desktop notification.
      window.finishReview = () => {
        tasks.push({id:'review:notification',kind:'review',title:'Completed background review',detail:'Ready',reviewId:'workbench-review',status:'completed',updatedAt:new Date().toISOString(),canCancel:false,canRetry:false});
        window.dispatchEvent(new CustomEvent('fixture-notification',{detail:{type:'show',delivery:{id:'explanation',kind:'explanation-ready',title:'Explanation ready',body:'Completed background review',target:{kind:'review',reviewId:'workbench-review'},keys:['explanation|workbench-review'],types:['explanation-ready']}}}));
      };
    })()`);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await clickControl(window.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await wait("!!document.querySelector('.review-narrative')");
    await click('Create interactive explanation');
    await wait("document.querySelector('[data-slot=toast]')?.textContent.includes('Building interactive explanation')");
    assert.equal(await js("!!document.querySelector('.review-tool-slot iframe')"), false);
    assert.equal(await js("!!document.querySelector('.review-code .review-diff')"), true);
    await click('View activity');
    await wait("document.querySelector('.activity-task')?.textContent.includes('Generating the example')");
    assert.equal(await js("!!document.querySelector('.activity-task [role=progressbar]')"), true);
    await capture('exploration-background');
    await js('document.querySelector(\'[aria-label="Close activity"]\').click()');
    await clickControl(window.webContents, 'queue');
    await wait("!!document.querySelector('.queue-list')");
    await js("document.querySelector('.queue-search input').focus()");
    await js('window.finishExploration()');
    await wait("document.querySelector('[data-slot=toast]')?.textContent.includes('Interactive explanation ready')");
    assert.equal(
      await js("document.activeElement === document.querySelector('.queue-search input')"),
      true,
      'Notification must not steal focus'
    );
    await capture('ready-notification-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('ready-notification-dark');
    window.setSize(800, 700);
    await laidOut();
    await capture('ready-notification-narrow');
    await js("document.documentElement.classList.remove('dark')");
    await capture('ready-notification-narrow-light');
    await js("document.documentElement.classList.add('dark')");
    assert.equal(
      await js(
        "(()=>{const t=document.querySelector('.app-toasts').getBoundingClientRect();return t.bottom<=innerHeight&&t.top>=document.querySelector('.app-titlebar').getBoundingClientRect().bottom})()"
      ),
      true
    );
    await js("document.querySelector('[data-slot=toast] .app-toast-action').click()");
    await wait("!!document.querySelector('.review-tool-slot iframe')");
    assert.equal(await js("document.querySelector('[aria-label=\"Explanation section\"]').value"), '1');
    assert.equal(
      await js('Number(document.body.dataset.explainerCalls)'),
      1,
      'Opening a completed result uses its saved artifact'
    );
    await wait("!document.querySelector('[data-slot=toast]')");
    await js('window.finishReview()');
    await wait("document.querySelector('[data-slot=toast]')?.textContent.includes('Explanation ready')");
    // The Activity drawer no longer raises its own toast for the same completion.
    await pollActivity();
    assert.equal(await js("document.querySelectorAll('[data-slot=toast]').length"), 1, 'One surface per event');
    await js("document.querySelector('[data-slot=toast] .app-toast-action').click()");
    await wait("!document.querySelector('.review-tool-slot iframe') && !!document.querySelector('.review-toolbar')");
    await wait("!document.querySelector('[data-slot=toast]')");
    await pollActivity();
    assert.equal(

      await js("document.querySelectorAll('[data-slot=toast]').length"),
      0,
      'Repeated polling must not duplicate ready notifications'
    );

    console.log('Workbench browser checks passed. Screenshots: ' + shots);
  } catch (error) {
    console.error(error);
    console.log(await js('document.body.innerText'));
    await capture('failure');
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(Number(process.exitCode ?? 0));
  }
});

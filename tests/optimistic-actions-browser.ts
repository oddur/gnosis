import { captureStill, loadWorkbenchPage, setViewport, waitFor, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { menuAction } from './entry-menu-helpers';

/**
 * Optimistic writes. Every write here waits until the test answers it, as a slow GitHub would. The page must show
 * the change before the answer, roll it back with the reader's text kept and a Retry when GitHub refuses, and show
 * GitHub's real object exactly once after the write and the follow-up read. All GitHub data is synthetic; nothing
 * reaches GitHub.
 */
app.disableHardwareAcceleration();
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    useContentSize: true,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const errors: string[] = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' && !message.includes('ResizeObserver')) errors.push(message);
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string, ms = 15_000) => waitFor(win.webContents, code, { timeoutMs: ms });
  /**
   * The change shows before GitHub answers. Each write is held until the test settles it, so a change seen while the
   * write is still held came from the optimistic layer, however slow the runner; how fast it shows is not checked here.
   */
  const instantly = (code: string) => wait(code);
  /**
   * GitHub's follow-up read: once it clears every confirmed patch, the page shows GitHub's copy alone, so a count or a
   * comment cannot be shown twice from the optimistic layer and the read together.
   */
  const refreshed = async () => {
    await js('window.optimisticFixture.refresh()');
    await waitForValue(win.webContents, 'window.optimisticFixture.patches()', [], 'The read cleared the confirmed patches');
  };
  const click = (label: string, scope = 'document') =>
    js(
      `(()=>{const b=[...${scope}.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  const type = (selector: string, text: string) =>
    js(
      `(()=>{const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
  const T1 = 'document.querySelector(\'.feedback-entry[data-feedback-id="t1"]\')';
  const held = () => js<string[]>('window.optimisticFixture.held()');
  const settle = (outcome = 'ok') => js(`window.optimisticFixture.settle(${JSON.stringify(outcome)})`);
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    const image = await captureStill(win);
    const dir = path.resolve('.impeccable/review/optimistic-actions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
  };
  /** Comments in the open thread with this exact text. */
  const copiesOf = (text: string) =>
    `[...document.querySelectorAll('.feedback-timeline .github-thread-comments article')].filter(a=>a.querySelector('.github-comment-body, .markdown, p')&&a.textContent.includes(${JSON.stringify(text)})).length`;
  const copies = (text: string) => js<number>(copiesOf(text));
  const pendingComments = () =>
    js<number>(
      "document.querySelectorAll('.feedback-timeline .github-thread-comments article[data-sending]').length"
    );
  // A write the test forgot to answer stalls a step: report where, before the runner's own timeout.
  setTimeout(() => {
    console.error('Optimistic action checks stalled.', errors.join('\n'));
    void held()
      .then((writes) => console.error('Held:', JSON.stringify(writes)))
      .finally(() => app.exit(1));
  }, 150_000).unref();
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&github-sync&optimistic-actions`);
    await waitForWorkbenchQueue(win.webContents);
    const url = await js<string>('window.optimisticFixture.url');
    const u = JSON.stringify(url);
    const row = `[...document.querySelectorAll('.queue-item')].find(r=>r.textContent.includes('Fix reconnect'))`;

    // ── Queue: counts and draft state follow the write at once, and roll back ──
    await wait(`!!${row}?.querySelector('.queue-comments[aria-label="4 comments, including inline review comments"]')`);
    await js(
      `window.reply=window.electronAPI.feedbackAction({prUrl:${u},action:'reply',sourceId:'c1',body:'Added the shutdown order.'});0`
    );
    await instantly(`!!${row}?.querySelector('.queue-comments[aria-label="5 comments, including inline review comments"]')`);
    assert.deepEqual(await held(), ['feedback-reply'], 'The count moved before GitHub answered');
    await settle('ok');
    await js('window.reply');
    await refreshed();
    await waitForValue(
      win.webContents,
      `!!${row}?.querySelector('.queue-comments[aria-label="5 comments, including inline review comments"]')`,
      true,
      'GitHub’s count replaces the optimistic one without counting twice'
    );

    await js(
      `window.draft=window.electronAPI.performPrAction({account:'oddur',kind:'convert-draft',url:${u},revisions:[]}).catch(e=>e.message);0`
    );
    await instantly(`!!${row}?.querySelector('.queue-pr-icon.is-draft')`);
    await settle('Resource not accessible by integration');
    assert.equal(await js('window.draft'), 'Resource not accessible by integration');
    await instantly(`!!${row}?.querySelector('.queue-pr-icon.is-open')`);
    assert.deepEqual(await js('window.optimisticFixture.patches()'), [], 'The failed write left nothing behind');

    // ── A reply: sending at once, then the real comment exactly once ──
    await js(`${row}.querySelector('.queue-row-main').click()`);
    await click('Open PR');
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Conversation')");
    await click('Conversation');
    await wait('!!document.querySelector(\'[data-feedback-id="t1"]\')');
    await js('document.querySelector(\'[data-feedback-id="t1"]\').click()');
    await wait("document.querySelector('.feedback-entry[data-feedback-id=\"t1\"]')?.textContent.includes('reconnect timer')");
    await wait(`[...${T1}.querySelectorAll('button')].some(b=>b.textContent.trim()==='Reply'&&b.getBoundingClientRect().width>0)`);
    await click('Reply', T1);
    await type('.feedback-entry[data-feedback-id="t1"] textarea', 'The timer now checks the closed flag.');
    await click('Reply on GitHub', T1);
    await instantly("document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-sending')?.textContent==='Sending…'");
    assert.equal(await pendingComments(), 1);
    assert.equal(
      await js("!!document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] textarea')"),
      false,
      'The composer closed: the text shows as the comment'
    );
    assert.deepEqual(await held(), ['thread-reply']);
    await capture('reply-pending');
    await settle('ok');
    await wait("!document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] article[data-sending]')");
    assert.equal(await copies('The timer now checks the closed flag.'), 1, 'The real comment replaced the sending one');
    await refreshed();
    await waitForValue(win.webContents, copiesOf('The timer now checks the closed flag.'), 1, 'GitHub’s read shows it once, not twice');

    // ── A reply GitHub refuses: rolled back, the text kept, Retry sends it ──
    await click('Reply', T1);
    await type('.feedback-entry[data-feedback-id="t1"] textarea', 'Also covered the shutdown test.');
    await click('Reply on GitHub', T1);
    await instantly(`document.querySelectorAll('.feedback-entry[data-feedback-id="t1"] article[data-sending]').length===1`);
    await settle('GitHub is unavailable (502). Try again in a moment.');
    await wait("!!document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] [role=alert]')");
    assert.equal(await pendingComments(), 0, 'The sending comment is gone');
    assert.equal(await copies('Also covered the shutdown test.'), 0);
    assert.equal(
      await js("document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] textarea')?.value"),
      'Also covered the shutdown test.',
      'The text is back in the composer'
    );
    const alert = await js<string>("document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] [role=alert]').textContent");
    assert.match(alert, /Reply wasn’t posted/);
    assert.match(alert, /GitHub is unavailable \(502\)/);
    await capture('reply-error');
    await click('Retry', T1);
    await instantly(
      "document.querySelectorAll('.feedback-entry[data-feedback-id=\"t1\"] article[data-sending]').length===1 && !document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] [role=alert]')"
    );
    await settle('ok');
    await wait("!document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] article[data-sending]')");
    assert.equal(await copies('Also covered the shutdown test.'), 1);
    assert.equal(
      await js("document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] textarea')?.value ?? ''"),
      '',
      'The sent text left the composer'
    );
    await refreshed();
    await waitForValue(win.webContents, copiesOf('Also covered the shutdown test.'), 1);

    // ── A PR comment from the composer under the timeline: in the timeline at once, as written, then GitHub's ──
    const COMPOSER = "document.querySelector('.feedback-comment-composer')";
    const composerText = `${COMPOSER}?.querySelector('textarea')`;
    /** Timeline comments with this exact text, and how many of them are still sending. */
    const timelineComments = (text: string) =>
      `(()=>{const a=[...document.querySelectorAll('.feedback-timeline article.feedback-message')].filter(a=>a.querySelector('.feedback-entry-body')?.textContent.trim()===${JSON.stringify(text)});return a.length+':'+a.filter(a=>a.dataset.sending).length})()`;
    // The palette's Comment on PR, from another tab with the conversation scrolled: the tab's scroll restore must not
    // undo the scroll to the composer.
    const PAGE = "document.querySelector('.pr-summary-content')";
    const inView = `(()=>{const r=${composerText}?.getBoundingClientRect();return !!r&&r.height>0&&r.top>=0&&r.bottom<=innerHeight})()`;
    await js(
      `(()=>{const p=${PAGE};window.pageScrolled=false;p.addEventListener('scroll',()=>{window.pageScrolled=true},{once:true});p.scrollTop=120;return 0})()`
    );
    await wait('window.pageScrolled');
    assert.equal(await js(inView), false, 'The composer starts out of view');
    await click('Changes');
    await wait("document.querySelector('[role=tab][data-state=active]')?.textContent.trim()==='Changes'");
    await js('document.activeElement?.blur(); 0');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'k', modifiers: ['meta'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'k', modifiers: ['meta'] });
    await wait("!!document.querySelector('.global-command-dialog input[role=combobox]')");
    await js(
      `(()=>{const e=document.querySelector('.global-command-dialog input[role=combobox]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'> comment on pr');e.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await wait(
      "document.querySelector('.global-command-results')?.getAttribute('aria-busy')==='false' && document.querySelector('.global-command-results [cmdk-item][aria-selected=true]')?.textContent.includes('Comment on PR')"
    );
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await wait(
      `!document.querySelector('.global-command-dialog') && document.querySelector('[role=tab][data-state=active]')?.textContent.trim()==='Conversation' && document.activeElement===${composerText}`
    );
    // In view, below where the reader left the page: the restore of that offset stopped.
    await wait(`${PAGE}.scrollTop>120 && ${inView}`);

    // A filter that would hide the new comment gives way to All when it posts.
    const filterButton = (name: string) =>
      `[...document.querySelectorAll('.feedback-filters button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(name)}))`;
    await js(`${filterButton('Unresolved')}.click()`);
    await wait(`${filterButton('Unresolved')}?.getAttribute('aria-pressed')==='true'`);
    await type('.feedback-comment-composer textarea', 'Rebased on main.');
    await click('Comment', COMPOSER);
    await instantly(`${filterButton('All')}?.getAttribute('aria-pressed')==='true' && ${timelineComments('Rebased on main.')}==='1:1'`);
    assert.deepEqual(await held(), ['pr-comment'], 'The comment shows before GitHub answers');
    assert.equal(await js(`${composerText}.value`), '', 'The composer emptied: the text shows as the comment');
    await capture('pr-comment-pending');
    await settle('ok');
    await wait(`${timelineComments('Rebased on main.')}==='1:0'`);
    await refreshed();
    await waitForValue(win.webContents, timelineComments('Rebased on main.'), '1:0', 'GitHub’s read shows it once, as written');

    // ── A PR comment GitHub refuses: rolled back, the text kept with the reason, sent with ⌘↩ ──
    // The filter that gave way to All comes back when GitHub refuses.
    await js(`${filterButton('Unresolved')}.click()`);
    await wait(`${filterButton('Unresolved')}?.getAttribute('aria-pressed')==='true'`);
    await type('.feedback-comment-composer textarea', 'Ready for another look.');
    await js(`${composerText}.focus()`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['meta'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['meta'] });
    await instantly(`${timelineComments('Ready for another look.')}==='1:1'`);
    // The reader starts another comment while GitHub answers: the refused text is put back below it, not dropped.
    await type('.feedback-comment-composer textarea', 'Also rebased.');
    await settle('Resource not accessible by integration');
    await wait(`!!${COMPOSER}?.querySelector('[role=alert][data-action="pr-comment"]')`);
    await wait(`${filterButton('Unresolved')}?.getAttribute('aria-pressed')==='true'`);
    await js(`${filterButton('All')}.click()`);
    await wait(`${filterButton('All')}?.getAttribute('aria-pressed')==='true'`);
    assert.equal(await js(timelineComments('Ready for another look.')), '0:0', 'The sending comment is gone');
    assert.equal(
      await js(`${composerText}.value`),
      'Also rebased.\n\nReady for another look.',
      'Both texts are in the composer: the new one, then the refused one'
    );
    await capture('pr-comment-error');
    // Retry sends the text as the reader edited it after the failure, not the text that failed.
    await type('.feedback-comment-composer textarea', 'Ready for another look, rebased.');
    await click('Retry', COMPOSER);
    await instantly(`${timelineComments('Ready for another look, rebased.')}==='1:1' && !${COMPOSER}.querySelector('[role=alert]')`);
    assert.equal(await js(timelineComments('Ready for another look.')), '0:0', 'The failed text is not posted');
    assert.equal(await js(`${composerText}.value`), '', 'The edited text left the composer');
    await settle('ok');
    await wait(`${timelineComments('Ready for another look, rebased.')}==='1:0'`);
    await refreshed();
    await waitForValue(win.webContents, timelineComments('Ready for another look, rebased.'), '1:0');

    // ── A locked conversation: the composer and Reply give way to the reason; the draft is kept for later ──
    const replies = "document.querySelectorAll('.feedback-timeline .feedback-message-footer').length";
    await wait(`${replies}>0`);
    await type('.feedback-comment-composer textarea', 'Draft while locked.');
    // An open reply form gives way too, and keeps its draft.
    await js("[...document.querySelectorAll('.feedback-timeline .feedback-message-footer button')].at(-1).click()");
    await wait("!!document.querySelector('.feedback-timeline .feedback-reply-form textarea')");
    await type('.feedback-timeline .feedback-reply-form textarea', 'Reply while locked.');
    await js(`window.optimisticFixture.lock(${u}, true)`);
    await refreshed();
    await wait(
      `!!${COMPOSER}?.querySelector('[data-blocked=locked]') && ${replies}===0 && !document.querySelector('.feedback-timeline .feedback-reply-form') && !!document.querySelector('.feedback-timeline article [data-blocked=locked]')`
    );
    assert.equal(await js(`!!${composerText}`), false, 'No composer on a locked conversation');
    await capture('pr-comment-locked');
    await js(`window.optimisticFixture.lock(${u}, false)`);
    await refreshed();
    await wait(
      `${composerText}?.value==='Draft while locked.' && ${replies}>0 && document.querySelector('.feedback-timeline .feedback-reply-form textarea')?.value==='Reply while locked.'`
    );
    await click('Cancel', "document.querySelector('.feedback-timeline .feedback-reply-form')");
    await type('.feedback-comment-composer textarea', '');

    // ── Resolve: at once, rolled back on failure, then resolved ──
    await click('Resolve thread', T1);
    await instantly(
      "document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-thread-state')?.textContent.includes('Resolving…')"
    );
    await capture('resolve-pending');
    await settle('You do not have permission to resolve this thread.');
    await wait(
      "document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-thread-state')?.textContent.includes('Unresolved')"
    );
    assert.match(
      await js<string>("document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] [role=alert]').textContent"),
      /Thread wasn’t resolved\..*permission/
    );
    await capture('resolve-error');
    await click('Retry', T1);
    await instantly(
      "document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-thread-state')?.textContent.includes('Resolving…')"
    );
    await settle('ok');
    await wait(
      "document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-thread-state')?.textContent.includes('Resolved') && !document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-thread-state')?.textContent.includes('Unresolved')"
    );
    await refreshed();
    await wait(
      "document.querySelector('.feedback-entry[data-feedback-id=\"t1\"] .github-thread-state')?.textContent.includes('Resolved')"
    );

    // ── The header's Draft toggle (#542): it shows at once, rolls back on failure, and Undo writes the reverse ──
    await setViewport(win, 1600, 900);
    await js(`window.electronAPI.getPrActionState=async url=>{const m=(await window.electronAPI.workbenchQueue()).items.flatMap(i=>i.subject.members).find(m=>m.url===url);
      return {...m,account:'oddur',id:'PR_1',checkedAt:Date.now(),state:'OPEN',headRepo:m.repo,repository:m.repo,archived:false,canWrite:true,mergeable:'MERGEABLE',mergeState:'CLEAN',methods:['SQUASH'],defaultMethod:'SQUASH',autoMerge:null,canEnableAuto:true,canDisableAuto:false,canUpdateBranch:false,canChangeDraft:true,mergeQueue:false,inMergeQueue:false,stack:null};};0`);
    // ⋯ › Refresh reads the PR's actions again, now with the state above.
    await menuAction(js, await js<string>("document.querySelector('.pr-overview-heading .entry-menu-trigger').getAttribute('aria-label')"), 'Refresh GitHub status');
    // Draft lives in the merge-status popover (#690): reading it opens the popover first, as tests/pr-actions-browser.ts
    // does. Radix sets the trigger's data-state as the click commits, so a poll never toggles it shut.
    const showSettings = `(()=>{const c=document.querySelector('.pr-heading-meta .merge-readiness-chip');if(c&&c.dataset.state!=='open')c.click();return true})()`;
    const draft = `(${showSettings}&&[...document.querySelectorAll('.readiness-popover .pr-settings-actions [role=switch]')].find(b=>b.textContent==='Draft'))`;
    await wait(`${draft}?.getAttribute('aria-checked')==='false' && ${draft}?.getAttribute('aria-disabled')!=='true'`);
    await wait(`!!${draft}`);
    await js(`${draft}.click()`);
    await wait("window.optimisticFixture.held().includes('convert-draft')");
    // The popover may have closed (a toast click is outside it): open it again before reading the switch.
    await wait(`!!${draft}`);
    await instantly(`${draft}?.getAttribute('aria-checked')==='true'`);
    await instantly(`!!${row}?.querySelector('.queue-pr-icon.is-draft')`);
    await settle('Resource not accessible by integration');
    // The popover may have closed (a toast click is outside it): open it again before reading the switch.
    await wait(`!!${draft}`);
    await instantly(`${draft}?.getAttribute('aria-checked')==='false'`);
    await wait("document.querySelector('.pr-header-notes .pr-action-error')?.textContent.includes('Resource not accessible')");
    await wait(`!!${draft}`);
    await js(`${draft}.click()`);
    await wait("window.optimisticFixture.held().includes('convert-draft')");
    await settle('ok');
    await wait(`${draft}?.getAttribute('aria-checked')==='true'`);
    await js('window.optimisticFixture.refresh()');
    await wait("[...document.querySelectorAll('[data-slot=toast] button')].some(b=>b.textContent==='Undo')");
    await js("[...document.querySelectorAll('[data-slot=toast] button')].find(b=>b.textContent==='Undo').click()");
    await wait("window.optimisticFixture.held().includes('mark-ready')");
    // The popover may have closed (a toast click is outside it): open it again before reading the switch.
    await wait(`!!${draft}`);
    await instantly(`${draft}?.getAttribute('aria-checked')==='false'`);
    await settle('ok');
    await js('window.optimisticFixture.refresh()');
    await wait(`${draft}?.getAttribute('aria-checked')==='false' && !${row}?.querySelector('.queue-pr-icon.is-draft')`);

    assert.deepEqual(await held(), [], 'Every write was answered');
    assert.deepEqual(
      await js('window.optimisticFixture.patches()'),
      [],
      'Every patch was confirmed by GitHub’s reads and cleared'
    );
    assert.deepEqual(errors, []);
    console.log(
      'Optimistic action browser checks passed: queue counts and draft, reply, failed reply with retry, PR comment with palette, failure and lock, resolve, header Draft toggle.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    try {
      console.log('Held:', JSON.stringify(await held()));
      console.log('Patches:', JSON.stringify(await js('window.optimisticFixture.patches()')));
      console.log(errors.join('\n'));
      console.log(await js<string>('document.body.innerText.slice(0, 3000)'));
    } catch {
      /* The renderer is unavailable. */
    }
    app.exit(1);
  }
});

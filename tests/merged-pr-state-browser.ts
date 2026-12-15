import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';

/**
 * A PR that is queued or saved as open and then read as merged or closed renders that state, in the open
 * PR view and when it opens from a stale queue. Merged and closed PRs leave the queue, so the opened copy
 * cannot learn of the change from the queue itself.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string) => waitFor(win.webContents, code);
  const click = async (label: string) => {
    // The button can appear a moment after the action that shows it.
    await wait(
      `[...document.querySelectorAll('button')].some(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}))`
    );
    await js(
      `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click()})()`
    );
  };
  const state = () => js<string>("document.querySelector('.pr-state')?.textContent ?? ''");
  const openRow = async (title: string) => {
    await wait(`[...document.querySelectorAll('.queue-row-main')].some(b=>b.textContent.includes(${JSON.stringify(title)}))`);
    await js(`[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes(${JSON.stringify(title)})).click()`);
    await clickControl(win.webContents, 'openPr');
    await wait("!!document.querySelector('.pr-state')");
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary`);
    await waitForWorkbenchQueue(win.webContents);
    // GitHub's lifecycle comes only from mocked status reads; `window.dropMerged` stands in for the main
    // process, whose queue leaves out merged and closed PRs.
    await js(`(async()=>{
      window.lifecycle={};window.dropMerged=false;
      const queue=window.electronAPI.workbenchQueue;
      window.electronAPI.workbenchQueue=async(...args)=>{const q=await queue(...args);if(!window.dropMerged)return q;
        const open=i=>i.subject.members.some(m=>!window.lifecycle[m.url]||window.lifecycle[m.url].state==='open');
        return {...q,items:q.items.filter(open),revision:undefined};};
      const status=window.electronAPI.getPrStatus;
      window.electronAPI.getPrStatus=async(url,...rest)=>{const result=await status(url,...rest);return result&&window.lifecycle[url]?{...result,lifecycle:window.lifecycle[url]}:result;};
      // The header's actions (#542) read GitHub's state for the PR; every write is a mock.
      window.writes=[];window.opened=[];window.electronAPI.openExternal=async url=>{window.opened.push(url)};
      window.electronAPI.getPrActionState=async url=>{const q=await queue();const m=q.items.flatMap(i=>i.subject.members).find(m=>m.url===url);const life=window.lifecycle[url];
        return {...m,account:'oddur',id:'PR_'+m.number,checkedAt:Date.now(),state:life?(life.merged?'MERGED':life.state==='open'?'OPEN':'CLOSED'):'OPEN',headRepo:m.repo,repository:m.repo,headRepoCanWrite:true,headBranchExists:true,archived:false,canWrite:true,mergeable:'MERGEABLE',mergeState:'CLEAN',reviewDecision:'APPROVED',checkState:'SUCCESS',methods:['SQUASH'],defaultMethod:'SQUASH',autoMerge:null,canEnableAuto:false,canDisableAuto:false,canUpdateBranch:false,canChangeDraft:true,mergeQueue:false,inMergeQueue:false,stack:null};};
      // Close and reopen stand in for GitHub: a refusal when asked, else the PR's new state, newer than the last.
      window.failClose=false;window.actionHold=null;window.lifeAt=Date.now();
      window.electronAPI.performPrAction=async r=>{window.writes.push(r);await window.actionHold;
        if(r.kind==='close'&&window.failClose)throw Error('Resource not accessible by integration');
        if(r.kind==='close'||r.kind==='reopen')window.lifecycle[r.url]={state:r.kind==='close'?'closed':'open',merged:false,updatedAt:new Date(window.lifeAt+=1000).toISOString()};
        return {status:'completed',message:r.kind==='reopen'?'Reopened.':r.kind==='close'?'Closed.':'Deleted fix-0.'}};
    })()`);
    await openRow('Fix reconnect');
    assert.equal(await state(), 'Open');
    const url = await js<string>(
      "(async()=>(await window.electronAPI.workbenchQueue()).items.flatMap(i=>i.subject.members).find(m=>m.title.includes('Fix reconnect')).url)()"
    );
    const number = await js<number>(
      "(async()=>(await window.electronAPI.workbenchQueue()).items.flatMap(i=>i.subject.members).find(m=>m.title.includes('Fix reconnect')).number)()"
    );
    const menu = `Actions for PR #${number}`;
    /** Chooses `action` in the PR header's ⋯ menu, once it shows there enabled. */
    const headerMenu = async (action: string) => {
      const trigger = `[...document.querySelectorAll('.pr-overview-heading button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(menu)})`;
      await wait(`!!${trigger}`);
      await js(`(()=>{const b=${trigger};b.focus();b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));return 0})()`);
      const item = `[...document.querySelectorAll('[role=menuitem]')].find(i=>i.textContent===${JSON.stringify(action)}&&!i.hasAttribute('data-disabled'))`;
      await wait(`!!${item}`);
      await js(`${item}.click()`);
      await wait("!document.querySelector('[role=menu]')");
    };
    const closeDialog = `document.querySelector('[data-overview-dialog="close"]')`;
    const typeComment = (text: string) =>
      js(`(()=>{const t=${closeDialog}.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}));return 0})()`);
    const confirmClose = async () => {
      await wait(`!!${closeDialog}?.querySelector('[data-overview-confirm]:not(:disabled)')`);
      await js(`${closeDialog}.querySelector('[data-overview-confirm]').click()`);
      await wait(`!${closeDialog}`);
    };

    // The palette's Close PR… opens the same confirmation as the Overview's.
    await js('document.activeElement?.blur(); 0');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'k', modifiers: ['meta'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'k', modifiers: ['meta'] });
    await wait("!!document.querySelector('.global-command-dialog input[role=combobox]')");
    await js(
      `(()=>{const e=document.querySelector('.global-command-dialog input[role=combobox]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'> close pr');e.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    const paletteClose = "[...document.querySelectorAll('.global-command-results [cmdk-item]')].find(i=>i.textContent.includes('Close PR'))";
    await wait(`!!${paletteClose}`);
    await js(`${paletteClose}.click()`);
    await wait(`!document.querySelector('.global-command-dialog') && !!${closeDialog}`);
    assert.equal(await js('window.writes.length'), 0, 'Nothing closes before the confirmation');
    await js(`[...${closeDialog}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Cancel').click()`);
    await wait(`!${closeDialog}`);

    // GitHub refuses the close: the header shows Open again, with GitHub's reason.
    await js('window.failClose=true');
    await headerMenu('Close PR…');
    await typeComment('Superseded.');
    await confirmClose();
    await wait("!!document.querySelector('.write-failure[data-action=close-pr]')");
    assert.match(await js<string>("document.querySelector('.write-failure[data-action=close-pr]').textContent"), /Resource not accessible/);
    await wait("document.querySelector('.pr-state')?.textContent==='Open'");
    assert.equal(await js(`!!window.lifecycle[${JSON.stringify(url)}]`), false, 'The refused close changed nothing');

    // Closed from ⋯ with a comment: the header shows Closed before GitHub answers, and the request carries the comment.
    await js('window.failClose=false;window.actionHold=new Promise(r=>{window.releaseAction=r});0');
    await headerMenu('Close PR…');
    await typeComment('Superseded by #12.');
    await confirmClose();
    await wait("document.querySelector('.pr-state')?.textContent==='Closed'");
    assert.equal(await js(`!!window.lifecycle[${JSON.stringify(url)}]`), false, 'Closed shows before GitHub answers');
    await js('window.releaseAction();window.actionHold=null;0');
    const close = await js<{ kind: string; comment?: string; url: string }>('window.writes.at(-1)');
    assert.deepEqual([close.kind, close.comment, close.url], ['close', 'Superseded by #12.', url]);
    await wait("!document.querySelector('.write-failure[data-action=close-pr]')");
    await wait("document.querySelector('.pr-state')?.textContent==='Closed' && !document.querySelector('[data-merge-action]')");

    // Reopen PR from ⋯: Open again, with no confirmation.
    await headerMenu('Reopen PR');
    await wait("window.writes.at(-1)?.kind==='reopen'");
    await wait("document.querySelector('.pr-state')?.textContent==='Open'");
    // Open again, the menu offers Close PR… again.
    await headerMenu('Close PR…');
    await wait(`!!${closeDialog}`);
    await js(`[...${closeDialog}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Cancel').click()`);
    await wait(`!${closeDialog}`);
    const writes = await js<number>('window.writes.length');

    // Merged from Gnosis, or on GitHub, while the view is open: the next status read updates it in place.
    await js(`window.lifecycle[${JSON.stringify(url)}]={state:'closed',merged:true,updatedAt:new Date(Date.now()+60000).toISOString()};window.dropMerged=true`);
    await js("window.dispatchEvent(new CustomEvent('gnosis-pr-action-completed',{detail:[]}))");
    await wait("document.querySelector('.pr-state')?.textContent==='Merged'");
    // A merged PR offers Delete branch and Revert in the header (#542), never Merge.
    await wait("[...document.querySelectorAll('.pr-header-actions button')].some(b=>b.textContent==='Delete branch…'&&b.getAttribute('aria-disabled')!=='true')");
    assert.equal(await js("!!document.querySelector('[data-merge-action]')"), false, 'No merge action for a merged PR');
    // Draft and Auto-merge live in the merge-status popover (#690). A merged PR has no merge status chip, so no
    // popover, and no toggle anywhere in the header.
    assert.equal(await js("!!document.querySelector('.pr-heading-meta .merge-readiness-chip')"), false, 'No merge-status popover on a merged PR');
    assert.equal(await js("document.querySelectorAll('.pr-overview-heading [role=switch], .pr-header-actions [role=switch], .pr-settings-actions').length"), 0, 'No draft or auto-merge toggles');
    await click('Revert…');
    await wait(`window.opened.includes(${JSON.stringify(url)})`);
    // Deleting the branch asks first.
    await click('Delete branch…');
    await wait("[...document.querySelectorAll('.pr-action-dialog button')].some(b=>b.textContent==='Delete branch'&&!b.disabled)");
    assert.equal(await js('window.writes.length'), writes, 'Nothing is deleted before the confirmation');
    await js("[...document.querySelectorAll('.pr-action-dialog button')].find(b=>b.textContent==='Delete branch').click()");
    await wait(`window.writes.length===${writes + 1}&&!document.querySelector('.pr-action-dialog')`);
    assert.equal(await js('window.writes.at(-1).kind'), 'delete-branch');

    // Back in the queue, the merged PR has left it.
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!!document.querySelector('.queue-list') && !document.querySelector('.pr-state')");
    await wait(`![...document.querySelectorAll('.queue-row-main')].some(b=>b.textContent.includes('Fix reconnect'))`);

    // Opened fresh from a stale queue that still lists it as open: the status read wins.
    await js(`window.dropMerged=false;window.lifecycle[${JSON.stringify(url)}]={state:'closed',merged:false,updatedAt:new Date(Date.now()+120000).toISOString()}`);
    await js("window.dispatchEvent(new CustomEvent('gnosis-pr-action-completed',{detail:[]}))");
    await openRow('Fix reconnect');
    await wait("document.querySelector('.pr-state')?.textContent==='Closed'");
    // A closed PR offers Reopen, which acts at once.
    assert.equal(await js("!!document.querySelector('[data-merge-action]')"), false);
    await wait("[...document.querySelectorAll('.pr-header-actions button')].some(b=>b.textContent==='Reopen'&&b.getAttribute('aria-disabled')!=='true')");
    await click('Reopen');
    await wait("window.writes.at(-1)?.kind==='reopen'");
    console.log('Merged PR state browser checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    console.error('PR state:', await state().catch(() => ''));
    console.error(await js<string>("document.querySelector('.workbench-home')?.innerText.slice(0, 1500) ?? ''").catch(() => ''));
    app.exit(1);
  }
});

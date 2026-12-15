import { clickControl } from './workbench-controls';
import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { captureStill, loadWorkbenchPage, waitFor, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 850,
    show: true,
    webPreferences: { backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string) => waitFor(win.webContents, code, { timeoutMs: 20_000 });
  const root = `document.querySelector('[data-workspace-active=true]')`;
  const click = async (label: string) =>
    js(
      `(()=>{const el=[...${root}.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)});if(!el)throw Error('Missing '+${JSON.stringify(label)});el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));el.click()})()`
    );
  const key = async (key: string, extra = {}) =>
    js(`window.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, bubbles: true, ...extra })}))`);
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    const image = await captureStill(win);
    fs.mkdirSync('/tmp/gnosis-workspace-tabs', { recursive: true });
    fs.writeFileSync('/tmp/gnosis-workspace-tabs/' + name + '.png', image.toPNG());
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw Error('Missing fixture URL');
    await loadWorkbenchPage(win, url + '?pr-summary&workspace-tabs&keep-progress');
    await waitForWorkbenchQueue(win.webContents);
    assert.equal(await js('document.querySelectorAll(".workspace-tab").length'), 1);
    // Tooltips open on hover and keyboard focus only, and close with the control they describe. Reported: the
    // Overview destination's tooltip stayed in the window's top-left corner, over the macOS window buttons,
    // after a PR opened and hid the queue behind it.
    const overview = `${root}.querySelector('.workbench-sidebar [aria-label="Overview"]')`;
    const tooltips = `[...document.querySelectorAll('[data-slot=tooltip-content]')].map(t=>t.textContent).join('|')`;
    const pointAt = async (element: string) => {
      const { x, y } = await js<{ x: number; y: number }>(
        `(()=>{const r=${element}.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`
      );
      // Two moves, as a real pointer makes: Radix keeps a tooltip open across the move that leaves its trigger.
      win.webContents.sendInputEvent({ type: 'mouseMove', x: x - 1, y });
      await wait(`${element}.matches(':hover')`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    };
    const away = `${root}.querySelector('.queue-list')`;
    win.focus();
    win.webContents.focus();
    await wait('document.hasFocus()');
    await js(
      `window.tooltipSeen=[];new MutationObserver(()=>{for(const t of document.querySelectorAll('[data-slot=tooltip-content]'))window.tooltipSeen.push(t.textContent)}).observe(document.body,{childList:true,subtree:true});true`
    );
    // Focus moved by the app, as when a dialog or menu returns it, opens nothing.
    await js(`${overview}.focus()`);
    assert.equal(await js(`document.activeElement===${overview}`), true);
    assert.equal(await js(tooltips), '', 'Programmatic focus opens no tooltip');
    // A screen reader moves focus without keys, so the closed tooltip's text stays in the trigger's description.
    assert.match(
      await js<string>(`${overview}.getAttribute('aria-description') ?? ''`),
      /act on now/
    );
    // The keyboard does open one, and leaving the window closes it.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await wait(
      `document.activeElement!==${overview} && !!document.activeElement.getAttribute('aria-label') && (${tooltips}).includes(document.activeElement.getAttribute('aria-label'))`
    );
    assert.equal(
      await js(`window.tooltipSeen.some(t=>t.includes('act on now'))`),
      false,
      'The focused Overview destination never showed its tooltip'
    );
    await js(`window.dispatchEvent(new Event('blur'))`);
    await wait(`!document.querySelector('[data-slot=tooltip-content]') /* window blur closes it */`);
    // Coming back to the window restores focus without a tooltip.
    await js(`document.activeElement.blur();window.dispatchEvent(new Event('focus'));${overview}.focus();true`);
    assert.equal(await js(tooltips), '', 'Window activation opens no tooltip');
    await js(`document.activeElement.blur()`);
    // Hover on a title bar control opens its tooltip below the row, clear of the window buttons.
    const toggle = `[...document.querySelectorAll('.app-titlebar .sidebar-toggle')].find(b=>b.checkVisibility())`;
    await pointAt(toggle);
    await wait(`(${tooltips}).includes('sidebar')`);
    await wait(
      `document.querySelector('[data-slot=tooltip-content]').getAnimations({subtree:true}).every(a=>a.playState==='finished')`
    );
    const placement = await js<{ top: number; row: number; left: number }>(
      `(()=>{const t=document.querySelector('[data-slot=tooltip-content]').getBoundingClientRect();return {top:t.top,left:t.left,row:document.querySelector('.app-titlebar').getBoundingClientRect().bottom}})()`
    );
    assert.ok(placement.top >= placement.row, `Title bar tooltip sits below the row: ${JSON.stringify(placement)}`);
    assert.ok(placement.left >= 8, `Title bar tooltip keeps clear of the window edge: ${JSON.stringify(placement)}`);
    await pointAt(away);
    await wait(`!document.querySelector('[data-slot=tooltip-content]') /* pointer away closes it */`);
    // A tooltip whose control goes away, here the expanded sidebar's Overview when a PR opens and the sidebar folds to
    // its rail, closes instead of staying behind.
    await pointAt(overview);
    await wait(`(${tooltips}).includes('act on now')`);
    await js(`${root}.querySelector('.queue-row-content').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    await wait(`!${root}.querySelector('.queue-list')?.checkVisibility()`);
    await wait(`!document.querySelector('[data-slot=tooltip-content]') /* hidden control closes it */`);
    await key('[', { metaKey: true });
    await wait(`!!${root}.querySelector('.queue-list')?.checkVisibility()`);
    await pointAt(away);
    await js(`document.activeElement?.blur()`);
    // A menu action must dismiss its portal before the source workspace is hidden.
    for (const mode of ['context', 'overflow']) {
      await js(`(()=>{const row=${root}.querySelector('.queue-row');
        if (${JSON.stringify(mode)}==='context') { const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:r.left+40,clientY:r.top+20})); }
        else row.querySelector('.entry-menu-trigger').click();
      })()`);
      await wait(`!!document.querySelector('[role=menuitem][aria-label="Open in new tab"]')`);
      await js(`document.querySelector('[role=menuitem][aria-label="Open in new tab"]').click()`);
      await wait(
        `document.querySelectorAll('.workspace-tab').length===2 && !!${root}.querySelector('.pr-summary-page')`
      );
      await waitForValue(
        win.webContents,
        `[...document.querySelectorAll('[role=menu]')].some(menu=>menu.getClientRects().length>0 && getComputedStyle(menu).visibility!=='hidden')`,
        false,
        `${mode} menu is not visible over the new tab`
      );
      await waitForValue(
        win.webContents,
        `document.querySelectorAll('[role=menu]').length`,
        0,
        `${mode} menu closes after opening a foreground tab`
      );
      await js(`document.querySelectorAll('.workspace-tab-select')[0].click()`);
      // Activating a tab moves focus to it on the next frame. Wait for that, or the move can land after the
      // keyboard opens the menu below and close it again, which happens when frames are slow (macOS CI).
      await wait(
        `!!${root}.querySelector('.queue-list') && document.activeElement===document.querySelectorAll('.workspace-tab-select')[0]`
      );
      assert.equal(
        await js(`document.querySelectorAll('[role=menu]').length`),
        0,
        `${mode} menu stays closed when returning to its tab`
      );
      await js(
        `(()=>{const trigger=${root}.querySelector('.queue-row .entry-menu-trigger');trigger.focus();trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));})()`
      );
      await wait(`!!document.querySelector('[role=menuitem][aria-label="Open in new tab"]')`);
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      await wait(`!document.querySelector('[role=menu]')`);
      await js(`document.querySelectorAll('.workspace-tab-close')[1].click()`);
      await wait(`document.querySelectorAll('.workspace-tab').length===1`);
    }
    await js(
      `window.tabReads=0;const mark=window.electronAPI.workbenchMarkPrRead;window.electronAPI.workbenchMarkPrRead=(...args)=>{window.tabReads++;return mark(...args)};window.tabRefreshes=0;window.inSnapshot=false;const snapshot=window.electronAPI.workbenchSnapshot;window.electronAPI.workbenchSnapshot=(...args)=>{window.inSnapshot=true;try{return snapshot(...args)}finally{window.inSnapshot=false}};const refresh=window.electronAPI.workbenchQueue;window.electronAPI.workbenchQueue=(...args)=>{if(!window.inSnapshot)window.tabRefreshes++;return refresh(...args)};true;`
    );
    await js(
      `${root}.querySelector('.queue-row-main').dispatchEvent(new MouseEvent('click',{bubbles:true,metaKey:true}))`
    );
    await wait('document.querySelectorAll(".workspace-tab").length===2');
    assert.equal(await js(`${root}.querySelector('.queue-list')!==null`), true, 'modified click leaves queue active');
    assert.equal(await js('window.tabReads'), 0, 'unopened background tab does not mark PR read');
    // Resting on a background tab prepares its PR, as resting on a queue row does; leaving clears it.
    // The tab's rest fires through the predictor under the tabs' own owner; leave only once it has.
    await js(`(async()=>{window.tabIntents=[];window.electronAPI.prOpenIntent=targets=>{window.tabIntents.push(targets&&targets.map(t=>t.url))};
      const {predictor}=await import('/lib/predictions.ts');const intent=predictor.intent.bind(predictor);window.tabRested=false;
      predictor.intent=(owner,prediction)=>{if(owner==='workspace-tabs'&&prediction)window.tabRested=true;return intent(owner,prediction)};
      document.querySelectorAll('.workspace-tab-select')[1].dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));})()`);
    await wait('window.tabRested');
    await js(
      "document.querySelectorAll('.workspace-tab-select')[1].dispatchEvent(new PointerEvent('pointerout',{bubbles:true,relatedTarget:document.body}))"
    );
    // The queue row that keeps keyboard focus after the click may prepare the same PR too; leaving the tab clears it.
    await wait('window.tabIntents.length>=2&&window.tabIntents.at(-1)===null').catch(async (error: unknown) => {
      throw new Error(`${String(error)} ${JSON.stringify(await js("({intents:window.tabIntents,focus:document.hasFocus()})"))}`);
    });
    assert.ok(await js<boolean>("window.tabIntents.slice(0,-1).every(t=>t?.length===1&&t[0].startsWith('https://github.com/'))"), 'The tab\'s PR is prepared');
    assert.equal(await js('window.tabIntents.filter(t=>t===null).length'), 1, 'Leaving the tab clears the intent');
    assert.equal(await js('window.tabReads'), 0, 'Preparing a tab does not mark its PR read');
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`${root}.querySelector('.pr-summary-page')!==null`);
    // The PR's actions are in the header's tab row on every tab (#542): Review PR stays in the same place on Changes,
    // which hands it its drafts instead of showing a second Review PR in its toolbar.
    const reviewAction = `${root}.querySelector('.pr-header-actions .pr-review-action')`;
    await wait(`!!${reviewAction}`);
    const reviewAt = await js<number>(`${reviewAction}.getBoundingClientRect().right`);
    await clickControl(win.webContents, 'changes');
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    await wait(`${root}.querySelectorAll('.pr-header-actions .pr-review-action').length===1`);
    assert.equal(await js(`Math.round(${reviewAction}.getBoundingClientRect().right)`), Math.round(reviewAt), 'Review PR keeps its place');
    assert.equal(await js(`[...${root}.querySelectorAll('.pr-changes button')].some(b=>/^Review/.test(b.textContent.trim()))`), false, 'One Review PR');
    await wait(`document.querySelectorAll('.workspace-tab-select')[1].title.includes('Changes')`);
    await js(`${root}.dataset.marker='retained';window.beforeSwitch=window.tabRefreshes;`);
    await js(`document.querySelectorAll('.workspace-tab-select')[0].click()`);
    await wait(`${root}.querySelector('.queue-list')!==null`);
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    assert.equal(await js(`${root}.dataset.marker`), 'retained');
    assert.equal(
      await js('window.tabRefreshes-window.beforeSwitch'),
      0,
      'resuming views uses local snapshot, not discovery'
    );
    assert.equal(await js('document.querySelectorAll(".activity-capsule").length'), 1, 'one global Activity surface');
    // Browser history belongs to this PR tab; switching to the queue must not
    // make its Back command change the PR tab's position.
    await clickControl(win.webContents, 'conversation');
    await key('[', { metaKey: true });
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    await js(`document.querySelectorAll('.workspace-tab-select')[0].click()`);
    await wait(`${root}.querySelector('.queue-list')!==null`);
    await key('[', { metaKey: true });
    assert.equal(await js(`${root}.querySelector('.queue-list')!==null`), true);
    await js(
      `${root}.querySelector('.queue-list').scrollTop=450;window.queueScroll=${root}.querySelector('.queue-list').scrollTop;`
    );
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    await js(`document.querySelectorAll('.workspace-tab-select')[0].click()`);
    await wait(`${root}.querySelector('.queue-list')!==null`);
    assert.equal(
      await js(`${root}.querySelector('.queue-list').scrollTop`),
      await js('window.queueScroll'),
      'queue scroll does not snap to the selected row'
    );
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    await capture('changes');
    await key('t', { metaKey: true });
    await wait('document.querySelectorAll(".workspace-tab").length===3');
    await wait(`${root}.querySelector('.queue-list')!==null`);
    // The former demo cap must not survive the production implementation.
    for (let i = 0; i < 3; i++) {
      await key('t', { metaKey: true });
      await wait(`document.querySelectorAll('.workspace-tab').length===${4 + i}`);
      await wait(`${root}.querySelector('.queue-list')!==null`);
    }
    assert.equal(await js('document.querySelectorAll(".workspace-tab").length'), 6);
    await key('2', { metaKey: true });
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    await key('w', { metaKey: true });
    await wait('document.querySelectorAll(".workspace-tab").length===5');
    await key('T', { metaKey: true, shiftKey: true });
    await wait('document.querySelectorAll(".workspace-tab").length===6');
    await wait(`${root}.querySelector('.pr-changes')!==null`);
    // The original tab remains independent from the reopened PR.
    await js(`document.querySelectorAll('.workspace-tab-select')[0].click()`);
    await wait(`${root}.querySelector('.queue-list')!==null`);
    await key('Tab', { ctrlKey: true });
    await wait('document.querySelectorAll(".workspace-tab-select")[1].getAttribute("aria-selected")==="true"');
    await capture('desktop');
    win.setSize(1000, 800);
    await wait('innerWidth<=1000');
    await capture('laptop');
    // Tabs are saved shortly after they change; wait for the save that has all six.
    await wait(
      `(()=>{try{const saved=JSON.parse(localStorage.getItem('gnosis-workspace-tabs:v1:oddur'));return saved.version===1&&saved.tabs.length===6}catch{return false}})()`
    );
    const saved = await js<string | null>(`localStorage.getItem('gnosis-workspace-tabs:v1:oddur')`);
    assert.ok(saved?.includes('"version":1'), 'tabs saved through review-state storage');
    await win.loadURL(url + '?pr-summary&workspace-tabs&keep-progress');
    await wait('document.querySelectorAll(".workspace-tab").length===6');
    assert.equal(await js(`document.querySelectorAll('[data-workspace-active=true]').length`), 1);
    await loadWorkbenchPage(win, url + '?pr-summary');
    await waitForWorkbenchQueue(win.webContents);
    // Expand a stack and open its member twice. Neither gesture should select the stack or leave the queue.
    const disclosure = `${root}.querySelector('.queue-disclosure:not(:disabled)')`;
    await wait(`!!${disclosure}`);
    const expanded = await js<boolean>(`${disclosure}.getAttribute('aria-expanded')==='true'`);
    if (!expanded) await js(`${disclosure}.click()`);
    const memberRow = `${disclosure}.closest('.queue-item').querySelector('.queue-member')`;
    await wait(`!!${memberRow}?.querySelector('.queue-member-title') && !!${memberRow}?.querySelector('.entity-badge-pr')`);
    const currentTab = await js<string>(`${root}.id`);
    const selection = `[...${root}.querySelectorAll('.queue-row-main')].map(b=>b.getAttribute('aria-pressed'))`;
    const before = await js(selection);
    for (const selector of ['.queue-member-title', '.entity-badge-pr']) {
      await js(`${memberRow}.querySelector('${selector}').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true}))`);
      await wait('document.querySelectorAll(".workspace-tab").length===2');
      assert.equal(await js(`${root}.id`), currentTab);
      assert.deepEqual(await js(selection), before);
      await js(`document.querySelectorAll('.workspace-tab-close')[1].click()`);
      await wait('document.querySelectorAll(".workspace-tab").length===1');
    }
    if (!expanded) await js(`${disclosure}.click()`);
    // Two tabs may inspect the same explanation without sharing unfinished input.
    for (let i = 0; i < 2; i++) {
      await js(
        `${root}.querySelector('.queue-item:has(.queue-disclosure:not(:disabled)) .queue-row-main').dispatchEvent(new MouseEvent('click',{bubbles:true,metaKey:true}))`
      );
      await wait(`document.querySelectorAll('.workspace-tab').length===${i + 2}`);
    }
    const fillChat = (value: string) =>
      js(
        `(()=>{const el=${root}.querySelector('.chat-sheet textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`
      );
    for (const index of [1, 2]) {
      await js(`document.querySelectorAll('.workspace-tab-select')[${index}].click()`);
      await wait(`${root}.querySelector('.pr-summary-page')!==null`);
      await clickControl(win.webContents, 'explanation');
      await wait(`${root}.querySelector('.explanation-document')!==null`);
      await js(
        `document.activeElement?.blur();window.dispatchEvent(new KeyboardEvent('keydown',{key:'c',bubbles:true}))`
      );
      await wait(`${root}.querySelector('.chat-sheet textarea')!==null`);
      assert.equal(await js(`${root}.querySelector('.chat-sheet textarea').value`), '', 'new tab has its own composer');
      await fillChat(index === 1 ? 'First tab question' : 'Second tab question');
    }
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`${root}.querySelector('.chat-sheet textarea')?.value==='First tab question'`);
    await js(
      `${root}.querySelector('.explanation-document').scrollTop=350;window.readingPosition=${root}.querySelector('.explanation-document').scrollTop;`
    );
    await js(`document.querySelectorAll('.workspace-tab-select')[2].click()`);
    await wait(`${root}.querySelector('.chat-sheet textarea')?.value==='Second tab question'`);
    await js(`${root}.querySelector('.explanation-document').scrollTop=0;`);
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`${root}.querySelector('.chat-sheet textarea')?.value==='First tab question'`);
    assert.equal(
      await js(`${root}.querySelector('.explanation-document').scrollTop`),
      await js('window.readingPosition'),
      'same explanation keeps independent reading positions'
    );
    await capture('explanation-tabs');
    await js(
      `const loadPrefs=window.electronAPI.loadPreferences;window.electronAPI.loadPreferences=async()=>({...await loadPrefs(),theme:'dark'});document.documentElement.classList.add('dark');true;`
    );
    await capture('dark-tabs');
    // Authentication changes discard the old account's mounted views and history.
    await js(`window.electronAPI.getAuthState=()=>Promise.resolve({authenticated:true,login:'someone-else'});true;`);
    await js(`document.querySelectorAll('.workspace-tab-select')[0].click()`);
    await wait('document.querySelectorAll(".workspace-tab").length===1');
    await wait(`${root}.querySelector('.queue-list')!==null`);
    assert.ok(await js(`localStorage.getItem('gnosis-workspace-tabs:v1:oddur')!==null`));
    // Saved views retain their name and filters through menus and modified clicks.
    await js(
      `(()=>{const input=${root}.querySelector('.queue-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'reconnect');input.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await click('Save view…');
    await wait(`!!document.querySelector('.view-name-form input')`);
    await js(
      `(()=>{const input=document.querySelector('.view-name-form input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Reconnect work');input.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await js(`document.querySelector('.view-name-form').requestSubmit()`);
    await wait(
      `!!${root}.querySelector('.saved-view-link[aria-label="Reconnect work"]') && !document.querySelector('.view-name-form')`
    );
    for (const mode of ['context', 'overflow', 'command', 'middle']) {
      const source = await js(`${root}.id`);
      await js(`(()=>{const row=${root}.querySelector('.saved-view-row');const link=row.querySelector('.saved-view-link');
        if (${JSON.stringify(mode)}==='context') {const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:r.left+40,clientY:r.top+20}));}
        else if (${JSON.stringify(mode)}==='overflow') row.querySelector('.entry-menu-trigger').click();
        else link.dispatchEvent(new MouseEvent(${JSON.stringify(mode === 'middle' ? 'auxclick' : 'click')},{bubbles:true,cancelable:true,button:${mode === 'middle' ? 1 : 0},metaKey:${mode === 'command'}}));
      })()`);
      if (mode === 'context' || mode === 'overflow') {
        await wait(`!!document.querySelector('[role=menuitem][aria-label="Open in new tab"]')`);
        await js(`document.querySelector('[role=menuitem][aria-label="Open in new tab"]').click()`);
      } else assert.equal(await js(`${root}.id`), source, `${mode} keeps the saved view in the background`);
      await wait(`document.querySelectorAll('.workspace-tab').length===2`);
      await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
      await wait(`!!${root}.querySelector('.saved-view-link.active[aria-label="Reconnect work"]')`);
      await wait(`${root}.querySelector('.queue-search input')?.value==='reconnect'`);
      await wait(`document.querySelectorAll('.workspace-tab-title')[1].textContent==='Reconnect work'`);
      assert.equal(await js(`document.querySelectorAll('[role=menu]').length`), 0);
      await js(`document.querySelectorAll('.workspace-tab-close')[1].click()`);
      await wait(`document.querySelectorAll('.workspace-tab').length===1 && ${root}.id===${JSON.stringify(source)}`);
    }
    // Listing titles update from local notifications while their workspace is hidden.
    await wait(`document.querySelector('.workspace-tab-count')?.textContent==='(1)'`);
    await js(
      `${root}.querySelector('.queue-row-main').dispatchEvent(new MouseEvent('click',{bubbles:true,metaKey:true}));`
    );
    await wait(`document.querySelectorAll('.workspace-tab').length===2`);
    await js(`document.querySelectorAll('.workspace-tab-select')[1].click()`);
    await wait(`!!${root}.querySelector('.pr-summary-page')`);
    assert.equal(await js(`${root}.id===document.querySelectorAll('.workspace-panel')[0].id`), false);
    await js(`window.listingOriginalSnapshot=window.electronAPI.workbenchSnapshot;window.listingUnread=true;window.listingExtra=true;window.listingSnapshots=0;
      window.electronAPI.workbenchSnapshot=async()=>{window.listingSnapshots++;const q=structuredClone(await window.listingOriginalSnapshot());
        for (const state of Object.values(q.readStates??{})) state.unread=[];
        for (const item of q.items) item.unreadUrls=[];
        if(window.listingExtra){const pr={...q.items[0].subject.members[0],url:'https://github.com/klang/engine/pull/9999',number:9999,title:'Reconnect live update'};
          q.items.push({attention:'other',unreadUrls:window.listingUnread?[pr.url]:[],subject:{id:pr.url,kind:'pr',title:pr.title,members:[pr],edges:[],warnings:[]}});}
        return q;};window.listingDiscoveryBefore=window.tabRefreshes;
      for(let i=0;i<20;i++)window.dispatchEvent(new Event('fixture-workbench-change'));`);
    await wait(
      `document.querySelector('.workspace-tab-count')?.textContent==='(2)' && document.querySelector('.workspace-tab').dataset.unread==='true'`
    );
    assert.equal(
      await js(`document.querySelectorAll('.workspace-tab')[1].querySelector('.workspace-tab-count')`),
      null,
      'PR detail tabs have no listing count'
    );
    assert.equal(await js('window.listingSnapshots'), 1, 'bursts share one local snapshot for all listing tabs');
    assert.equal(
      await js('window.tabRefreshes'),
      await js('window.listingDiscoveryBefore'),
      'tab counts do not request GitHub discovery'
    );
    await capture('listing-counts');
    await js(`window.listingUnread=false;window.dispatchEvent(new Event('fixture-pr-read-change'));`);
    await wait(`!document.querySelector('.workspace-tab').dataset.unread`);
    await js(`window.listingExtra=false;window.dispatchEvent(new Event('fixture-workbench-change'));`);
    await wait(`document.querySelector('.workspace-tab-count')?.textContent==='(1)'`);
    await js(`window.electronAPI.workbenchSnapshot=window.listingOriginalSnapshot;true;`);
    console.log(
      'Workspace tabs: background opening, retained Changes, local resume, shared Activity, six tabs, shortcuts, reopen and restore passed'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    app.exit(1);
  }
});

import { clickControl } from './workbench-controls';
import { captureStill, loadWorkbenchPage, reloadWorkbenchPage, waitFor, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { menuAction as performMenuAction } from './entry-menu-helpers';

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_event, _level, message) => console.log('renderer:', message));
  const js = <T = unknown>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const wait = (code: string) => waitFor(win.webContents, code);
  const click = async (text: string) => {
    await js(
      `(()=>{const b=[...document.querySelectorAll('button,[role=tab]:not(.workspace-tab-select)')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}));if(!b)throw Error('Missing '+${JSON.stringify(text)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  };
  const menuAction: typeof performMenuAction = async (js, target, action) => {
    console.log('Menu:', target, action);
    await performMenuAction(js, target, action);
  };
  const unread = (number: number) =>
    `window.electronAPI.workbenchSnapshot().then(q=>q.readStates['https://github.com/klang/engine/pull/${number}'].unread.length)`;
  const open = async (number: number) => {
    app.focus({ steal: true });
    win.focus();
    await wait('document.hasFocus()');
    await js(
      `document.querySelector('[aria-label="Actions for PR #${number}"]').closest('.queue-item').querySelector('.queue-row-main').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`
    );
    // Views stay mounted behind the queue, so a hidden heading from an earlier visit does not count.
    await wait(`[...document.querySelectorAll('.pr-overview-heading')].some(h=>h.checkVisibility())`);
  };
  const back = async () => {
    await clickControl(win.webContents, 'queue');
    // The queue stays mounted behind the PR; wait until it is shown again.
    await wait("!!document.querySelector('.queue-item')?.checkVisibility()");
  };
  const capture = async (name: string) => {
    win.show();
    win.focus();
    if (name === 'tooltip-dark') {
      await js("document.querySelector('.queue-item.is-unread .pr-unread-dot').scrollIntoView({block:'center'})");
      await wait("(r=>r.top>=0&&r.bottom<=innerHeight)(document.querySelector('.queue-item.is-unread .pr-unread-dot').getBoundingClientRect())");
      const { point, target, panel, queue } = await js<{
        point: { x: number; y: number }; target: string; panel?: DOMRect; queue: DOMRect;
      }>(`(() => {
        const dot = document.querySelector('.queue-item.is-unread .pr-unread-dot');
        const r = dot.getBoundingClientRect();
        const point = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        const hit = document.elementFromPoint(point.x, point.y);
        return {
          point, target: hit === dot ? 'unread' : hit?.outerHTML.slice(0, 140),
          panel: document.querySelector('.briefing-panel')?.getBoundingClientRect().toJSON(),
          queue: dot.closest('.queue-list').getBoundingClientRect().toJSON(),
        };
      })()`);
      assert.equal(target, 'unread', JSON.stringify({ point, target, panel, queue }));
      win.webContents.sendInputEvent({ type: 'mouseMove', ...point });
      await wait("!!document.querySelector('[role=tooltip]')");
    }
    if (!screenshotsEnabled()) return settleStill(win);
    const image = await captureStill(win);
    const dir = path.resolve('.impeccable/review/unread-prs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&unread&labels`);
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    app.focus({ steal: true });
    win.focus();
    await waitForWorkbenchQueue(win.webContents);
    await js(`(async()=>{
      const cache=(await import('/lib/inspection-cache.ts')).inspectionData;
      const setTargets=cache.setTargets;
      cache.setTargets=(...args)=>{window.preloadIntent=args[2];return setTargets(...args)};
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    await wait("window.preloadIntent?.unread?.length===2");
    assert.deepEqual(await js('window.preloadIntent.unread.slice().sort()'), [
      'https://github.com/klang/engine/pull/121', 'https://github.com/klang/engine/pull/152',
    ], 'Only unread stack members and PRs receive the unread preload priority');
    assert.equal(await js("document.querySelectorAll('.queue-item.is-unread').length"), 2);
    await js(
      "document.querySelector('[aria-label=\"Actions for PR #152\"]').closest('.queue-item').querySelector('.queue-row-main').click()"
    );
    assert.equal(await js(unread(152)), 1, 'Selection is not a visit');
    await js("document.querySelector('.queue-disclosure').click()");
    assert.equal(await js("document.querySelectorAll('.queue-member.is-unread').length"), 1);
    const checkUnreadAlignment = async () => {
      const positions = await js<number[]>(`[...document.querySelectorAll('.queue-list .pr-unread-dot')].map(dot => {
        const row = dot.closest('.queue-row, .queue-member');
        const marker = dot.getBoundingClientRect();
        const status = row.querySelector('.queue-status-line').getBoundingClientRect();
        return Math.abs(marker.top + marker.height / 2 - status.top - status.height / 2);
      })`);
      assert.equal(positions.length, 3, 'Unread PR, stack and expanded member');
      assert.ok(positions.every(offset => offset <= 1), 'Unread dots align with the status column');
    };
    await checkUnreadAlignment();
    await capture('queue-light');
    await js("document.querySelector('.queue-member.is-unread').scrollIntoView({block:'center'})");
    await capture('stack-members');
    await js("document.documentElement.classList.add('dark')");
    win.setSize(900, 760);
    await wait(`innerWidth===${win.getContentSize()[0]}`);
    await checkUnreadAlignment();
    await capture('queue-dark');
    assert.ok(await js(`[...document.querySelectorAll('.queue-member')].every(row => {
      const author = row.querySelector('.github-author').getBoundingClientRect();
      const signals = row.querySelector('.queue-signals').getBoundingClientRect();
      const labels = row.querySelector('.pr-labels:has(.pr-label)')?.getBoundingClientRect();
      return author.right <= signals.left && (!labels?.width || (labels.left >= author.right && labels.right <= signals.left));
    })`), 'Expanded stack labels and author badges stay clear of metadata and status in split view');
    await capture('tooltip-dark');
    win.setSize(640, 760);
    await wait(`innerWidth===${win.getContentSize()[0]}`);
    await capture('queue-narrow');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    win.setSize(1280, 800);
    await js("document.documentElement.classList.remove('dark')");
    await open(152);
    await wait(`${unread(152)}.then(n=>n===0)`);
    await wait("!window.preloadIntent.unread.includes('https://github.com/klang/engine/pull/152')");
    await js("window.dispatchEvent(new Event('fixture-new-commit'))");
    await wait(`${unread(152)}.then(n=>n===1)`);
    // The preload intent listing #152 as unread is the sign the open summary has taken in the new head.
    await wait("window.preloadIntent.unread.includes('https://github.com/klang/engine/pull/152')");
    assert.equal(await js(unread(152)), 1, 'Refreshing an open summary does not acknowledge new commits');
    await menuAction(js, 'Actions for PR #152', 'Mark as read');
    await menuAction(js, 'Actions for PR #152', 'Mark as unread');
    await clickControl(win.webContents, 'commits');
    await wait("!!document.querySelector('.commit-row')");
    await clickControl(win.webContents, 'conversation');
    assert.ok(await js<number>(unread(152)), 'Manual unread survives switching tabs during this visit');
    await back();
    await open(152);
    await wait(`${unread(152)}.then(n=>n===0)`);
    await back();
    // A waiting notification for a PR closes when that PR is marked read.
    await js(`window.dispatchEvent(new CustomEvent('fixture-notification',{detail:{type:'show',delivery:{id:'n121',kind:'approved',title:'maya approved',body:'Route worker commands',url:'https://github.com/klang/engine/pull/121',target:{kind:'pr',pr:{host:'github.com',owner:'klang',repo:'engine',number:121}},keys:['k'],types:['approved']}}}))`);
    await wait("!!document.querySelector('.app-toast[data-kind=approved]')");
    await menuAction(js, 'Stack actions', 'Mark as read');
    await wait(`${unread(121)}.then(n=>n===0)`);
    await wait("!document.querySelector('.app-toast[data-kind=approved]')");
    await menuAction(js, 'Stack actions', 'Mark as unread');
    await waitForValue(win.webContents, "document.querySelectorAll('.queue-member.is-unread').length", 3);
    await js(
      "document.querySelector('.queue-item .queue-disclosure').closest('.queue-item').querySelector('.queue-row-main').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))"
    );
    await wait("document.querySelectorAll('.stack-overview-member').length===3");
    assert.ok(await js<number>(unread(121)), 'Stack overview leaves member PRs unread');
    await js("document.querySelector('.stack-overview-member[data-pr-url$=\"/121\"] .stack-member-title > button:not(.entity-badge)').click()");
    await wait(`${unread(121)}.then(n=>n===0)`);
    await click('Back to stack');
    await menuAction(js, 'Stack actions', 'Mark as read');
    await back();
    await menuAction(js, 'Actions for PR #152', 'Mark as unread');
    await menuAction(js, 'Actions for PR #151', 'Mark as unread');
    await click('Filters');
    await js(`(()=>{const label=[...document.querySelectorAll('.queue-filter-fields label')].find(e=>e.textContent.startsWith('Read status'));const select=label.querySelector('select');select.value='unread';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await capture('filter-popover');
    await click('Close filters');
    await wait("document.querySelectorAll('.queue-item').length===2");
    await capture('unread-filter');
    await open(152);
    await wait(`${unread(152)}.then(n=>n===0)`);
    assert.ok(await js("[...document.querySelectorAll('.pr-overview-heading')].find(h=>h.checkVisibility()).textContent.includes('Add trace context')"));
    assert.match(
      await js<string>("document.querySelector('.pr-queue-navigation')?.textContent ?? document.body.innerText"),
      /2/,
      'Current PR stays in navigation until departure'
    );
    await back();
    await wait("document.querySelectorAll('.queue-item').length===1");
    await menuAction(js, 'Review queue actions', 'Mark visible PRs as read');
    await wait("document.querySelectorAll('.queue-item').length===0");
    await click('Clear filters');
    await wait("document.querySelectorAll('.queue-item').length===7");
    await menuAction(js, 'Actions for PR #152', 'Mark as unread');
    await wait("window.electronAPI.workbenchSnapshot().then(q=>q.filters.readStatus==='all')");
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&unread&labels`);
    await wait("document.querySelectorAll('.queue-item').length===7");
    assert.equal(await js(unread(152)), 1, 'Unread survives renderer restart');
    await click('Filters');
    const setReadStatus = (value: string) => js(`(()=>{const label=[...document.querySelectorAll('.queue-filter-fields label')].find(e=>e.textContent.startsWith('Read status'));const select=label.querySelector('select');select.value=${JSON.stringify(value)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await setReadStatus('read');
    await wait("document.querySelectorAll('.queue-item').length===6");
    await js("window.selectLabels(['critical'])");
    await wait("document.querySelectorAll('.queue-item').length===0");
    await setReadStatus('unread');
    await wait("document.querySelectorAll('.queue-item').length===1");
    await wait("window.electronAPI.workbenchSnapshot().then(q=>q.filters.readStatus==='unread'&&q.filters.labels.names.includes('critical'))");
    win.setSize(1100, 760);
    await wait('innerWidth<=1100');
    await js("document.documentElement.classList.add('dark')");
    await capture('read-status-label-filters-dark');
    await js("document.documentElement.classList.remove('dark')");
    await capture('read-status-label-filters-light');
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
    // The old document still answers for a moment after a reload; this waits for the new one.
    await reloadWorkbenchPage(win, "document.querySelectorAll('.queue-item').length===1");
    assert.ok(await js("document.querySelector('.queue-item').textContent.includes('Add trace context')"));
    assert.ok(await js("[...document.querySelectorAll('.queue-filter-chip')].some(e=>e.textContent.includes('Unread PRs'))"));
    console.log(
      'Unread PR browser checks passed: selection/open, stack members, live updates, manual override, filter stability, bulk read, persistence and light/dark UI.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

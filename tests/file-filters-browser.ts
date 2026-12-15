import { clickControl } from './workbench-controls';
import { captureStill, loadWorkbenchPage, setViewport, waitFor, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) =>
    window.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw Error(code + ': ' + String(error));
    }) as Promise<T>;
  const wait = (code: string) => waitFor(window.webContents, code);
  const expectValue = (code: string, expected: unknown, message?: string) =>
    waitForValue(window.webContents, code, expected, message);
  // The control an earlier click opens may render a moment later: wait for it, then click it.
  const click = async (label: string) => {
    const find = `[...document.querySelectorAll('button,[role=menuitem]')].sort((x,y)=>(x.closest('.workbench-sidebar')?1:0)-(y.closest('.workbench-sidebar')?1:0)).filter(b=>b.checkVisibility({visibilityProperty:true})).find(b=>b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)})`;
    await wait(`!!${find}`);
    await js(
      `(()=>{const b=${find};if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  };
  const pop = async () => {
    if (!(await js("!!document.querySelector('.raw-file-filter-popover')"))) await click('Filter files');
    await wait("!!document.querySelector('.raw-file-filter-popover input')");
  };
  const close = async () => {
    // The nested extension picker must finish closing before Escape targets its parent.
    await wait("!document.querySelector('.file-extension-popup')");
    await js(
      "document.querySelector('.raw-file-filter-popover')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    );
    await wait("!document.querySelector('.raw-file-filter-popover')");
  };
  const toggle = async (kind: number) => {
    await pop();
    await js(`document.querySelectorAll('.raw-file-filter-popover input')[${kind}].click()`);
    await wait("![...document.querySelectorAll('.raw-file-filter-popover input')].some(e=>e.disabled)");
    await close();
  };
  const shots = path.resolve('.impeccable/review/file-filters');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    window.show();
    window.focus();
    if (!screenshotsEnabled()) return settleStill(window);
    fs.writeFileSync(path.join(shots, name + '.png'), (await captureStill(window)).toPNG());
  };
  const visibleFiles = () =>
    js<string[]>(
      "[...document.querySelectorAll('.commit-stream-row')].filter(e=>e.checkVisibility({visibilityProperty:true})).map(e=>e.dataset.file)"
    );
  const openPr = async () => {
    await js(
      `window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll('*')].flatMap(e=>e.shadowRoot?window.deepAll(selector,e.shadowRoot):[])];void 0`
    );
    await waitForWorkbenchQueue(window.webContents);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()"
    );
    await clickControl(window.webContents, 'openPr');
    await clickControl(window.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-header, .file-filter-hidden')");
  };
  try {
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&file-filters`);
    // The header's actions are checked in their row, which needs the full 1280px a CI screen may not give the window.
    await setViewport(window, 1280, 800);
    await openPr();
    // Tree internals are library-owned; assert its visible file labels as well as diff rows.
    await wait('window.deepAll(\'[data-item-path="tests/__snapshots__/worker.snap"]\').length>0');
    assert.match(await js<string>("document.querySelector('.changes-progress').textContent"), /0 \/ 5/);
    await pop();
    await capture('desktop');
    await close();
    await toggle(0);
    await wait('!window.deepAll(\'[data-item-path="package-lock.json"]\').length>0');
    assert.equal((await visibleFiles()).includes('package-lock.json'), false);
    assert.equal((await visibleFiles()).includes('tests/__snapshots__/worker.snap'), false);
    assert.ok((await visibleFiles()).includes('tests/worker.test.ts'));
    await toggle(1);
    await wait('!window.deepAll(\'[data-item-path="tests/worker.test.ts"]\').length>0');
    assert.deepEqual((await visibleFiles()).sort(), ['src/other.ts', 'src/worker.ts']);
    assert.match(
      await js<string>("document.querySelector('.changes-progress').textContent"),
      /0 \/ 5/,
      'Hidden is not Viewed'
    );
    await capture('filtered');
    // A completed visible subset must not claim the full comparison is reviewed.
    await js(
      "[...document.querySelectorAll('.commit-stream-row button')].find(b=>b.textContent.trim()==='Viewed & next').click()"
    );
    await wait("document.querySelector('.changes-progress')?.textContent.includes('1 / 5')");
    assert.equal(await js("!!document.querySelector('.commit-viewed-complete')"), false);
    await clickControl(window.webContents, 'commits');
    await wait("!!document.querySelector('.commit-row') && !!document.querySelector('.changes-file-header')");
    await wait('window.deepAll(\'[data-item-path="src/worker.ts"]\').length>0');
    assert.equal(
      await js('window.deepAll(\'[data-item-path="tests/worker.test.ts"]\').length>0'),
      false,
      'Filters shared across tabs'
    );
    await capture('commits');
    await clickControl(window.webContents, 'changes');
    await wait("!!document.querySelector('.changes-file-header')");
    await pop();
    await click('Show hidden files');
    await close();
    await wait('window.deepAll(\'[data-item-path="package-lock.json"]\').length>0');
    // Per-path false override keeps a known lockfile visible, with automatic reset.
    // The lockfile sorts last, so reveal its header rather than relying on the window being tall enough.
    await wait("!!document.querySelector('.commit-stream-row[data-file=\"package-lock.json\"]')");
    await js(
      "document.querySelector('.commit-stream-row[data-file=\"package-lock.json\"]').scrollIntoView({block:'nearest'}); document.querySelector('.commit-diff-stream').dispatchEvent(new WheelEvent('wheel',{bubbles:true}))"
    );
    await click('File classification for package-lock.json');
    await wait("!!document.querySelector('[role=menu]')");
    assert.match(await js<string>("document.querySelector('[role=menu]').getAttribute('aria-describedby')"), /.+/);
    assert.equal(await js("document.querySelector('.file-kind-reasons')?.closest('[aria-disabled=true]')"), null);
    await capture('classification');
    await click('Treat as not generated');
    await toggle(0);
    await wait('window.deepAll(\'[data-item-path="package-lock.json"]\').length>0');
    assert.equal(await js('window.deepAll(\'[data-item-path="tests/__snapshots__/worker.snap"]\').length>0'), false);
    await click('File classification for package-lock.json');
    await click('Use automatic classification');
    await wait('!window.deepAll(\'[data-item-path="package-lock.json"]\').length>0');
    assert.notEqual(
      await js("document.querySelector('.commit-stream-row[data-active=true]')?.dataset.file"),
      'package-lock.json'
    );
    // New repository evidence is explicit; reading does not make files disappear.
    await js(
      "(async()=>{const snapshot=await window.electronAPI.getPrChanges('https://github.com/klang/engine/pull/150');window.dispatchEvent(new CustomEvent('fixture-file-classifications',{detail:snapshot}));})()"
    );
    await wait("document.body.textContent.includes('Apply updated file filters')");
    assert.ok((await visibleFiles()).includes('src/worker.ts'));
    await capture('pending');
    await click('Apply updated file filters');
    await wait("![...document.querySelectorAll('.changes-file-tree')].some(e=>e.getClientRects().length)");
    assert.equal(
      await js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Review PR #150')?.disabled"),
      false
    );
    assert.equal(
      await js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Pending comments')?.disabled"),
      false
    );
    assert.match(
      await js<string>(
        "document.getElementById(document.querySelector('[aria-label=\"Filter files\"]').getAttribute('aria-describedby')).textContent"
      ),
      /5 hidden/
    );
    await capture('empty');
    await click('Show hidden files');
    await wait("[...document.querySelectorAll('.changes-file-tree')].some(e=>e.getClientRects().length)");
    // Recover a failed save without losing previous filters.
    await js("sessionStorage.setItem('fixture-fail-file-filters','yes')");
    await toggle(1);
    // The shown view's file-filters alert. Commits, visited above, stays mounted in a hidden <Activity>
    // (components/PrSummary.tsx), whose effects are paused: a render there while the save had failed keeps its copy of
    // this alert until Commits shows again. That copy is not on screen, so it neither passes nor blocks these waits.
    const filterAlert =
      "[...document.querySelectorAll('.changes-notice[role=alert]')].find(e=>e.checkVisibility()&&e.textContent.includes('file filters'))";
    const alerts =
      "[...document.querySelectorAll('[role=alert]')].map(e=>({text:e.textContent.slice(0,120),shown:e.checkVisibility(),panel:e.closest('[role=tabpanel]')?.id??null,className:String(e.className).slice(0,60)}))";
    await waitFor(window.webContents, `${filterAlert}?.textContent.includes('Could not save file filters')`, { dump: alerts });
    await js("sessionStorage.removeItem('fixture-fail-file-filters')");
    await click('Retry file filters');
    await waitFor(window.webContents, `!${filterAlert}`, { dump: alerts });
    // Evidence for the hidden copy described above, in the CI log.
    const hiddenAlerts = await js<{ shown: boolean }[]>(alerts).then((list) => list.filter((alert) => !alert.shown));
    if (hiddenAlerts.length) console.log('Alerts in hidden views after the retry:', JSON.stringify(hiddenAlerts));
    await wait('!window.deepAll(\'[data-item-path="tests/worker.test.ts"]\').length>0');
    // Reload is a fresh renderer/store instance, preserving only durable mock storage.
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&file-filters`);
    await openPr();
    await pop();
    await expectValue("document.querySelectorAll('.raw-file-filter-popover input')[1].checked", true);
    await capture('persisted');
    await js("document.documentElement.classList.add('dark')");
    await capture('dark');
    // The viewport is emulated since the first layout check (setViewport), so the window's size does not reach the page.
    await setViewport(window, 900, 740);
    await capture('laptop');
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    await setViewport(window, 640, 800);
    await capture('narrow');
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    await setViewport(window, 1280, 800);
    await close();
    await js("document.documentElement.classList.remove('dark')");
    // Entirely hidden stack members retain identity and a reveal action.
    await toggle(0);
    await clickControl(window.webContents, 'queue');
    await wait("[...document.querySelectorAll('.queue-row-main')].some(b=>b.textContent.includes('Introduce a bounded'))");
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await clickControl(window.webContents, 'openStack');
    await clickControl(window.webContents, 'changes');
    await wait("document.querySelector('.file-filter-group')?.textContent.includes('PR #120')");
    assert.match(await js<string>("document.querySelector('.file-filter-group').textContent"), /1 file hidden/);
    await capture('stack');
    // Extension exclusions are a persistent noise filter, combined with both category filters.
    await js(
      'window.electronAPI.updateFileFilters({filters:{hideGenerated:false,hideTests:false,hiddenExtensions:[]}})'
    );
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&file-filters&extension-files`);
    await openPr();
    await pop();
    await click('File extensions');
    await wait('!!document.querySelector(\'[data-slot=combobox-item][data-value=".ts"]\')');
    await capture('extensions-light');
    await js('document.querySelector(\'[data-slot=combobox-item][data-value=".ts"]\').click()');
    await wait("window.electronAPI.loadFileFilters().then(s=>s.hiddenExtensions.includes('.ts'))");
    if (await js("!!document.querySelector('.file-extension-popup')")) await click('Done');
    await close();
    await wait('!window.deepAll(\'[data-item-path="src/worker.ts"]\').length');
    assert.equal(await js('window.deepAll(\'[data-item-path="tests/worker.test.ts"]\').length'), 0);
    assert.match(await js<string>("document.querySelector('.changes-progress').textContent"), /0 \/ 7/);
    await pop();
    await click('File extensions');
    await wait('!!document.querySelector(\'[data-slot=combobox-item][data-value=".snap"]\')');
    await js('document.querySelector(\'[data-slot=combobox-item][data-value=".snap"]\').click()');
    await wait("window.electronAPI.loadFileFilters().then(s=>s.hiddenExtensions.includes('.snap'))");
    if (await js("!!document.querySelector('.file-extension-popup')")) await click('Done');
    await close();
    await wait('!window.deepAll(\'[data-item-path="tests/__snapshots__/worker.snap"]\').length');
    await toggle(0);
    await wait('!window.deepAll(\'[data-item-path="package-lock.json"]\').length');
    await pop();
    await click('File extensions');
    await wait("!!document.querySelector('[data-slot=combobox-item][data-value=no-extension]')");
    await js("document.querySelector('[data-slot=combobox-item][data-value=no-extension]').click()");
    await wait("window.electronAPI.loadFileFilters().then(s=>s.hiddenExtensions.includes(''))");
    if (await js("!!document.querySelector('.file-extension-popup')")) await click('Done');
    await close();
    await wait("![...document.querySelectorAll('.changes-file-tree')].some(e=>e.getClientRects().length)");
    await capture('extensions-empty');
    await clickControl(window.webContents, 'commits');
    await wait("!!document.querySelector('.commit-row')");
    await wait("document.querySelector('[aria-label=\"Filter files\"]')?.textContent.includes('7 hidden')");
    await pop();
    await click('File extensions');
    await expectValue("document.querySelector('[data-value=\".ts\"]')?.getAttribute('aria-selected')", 'true');
    await click('Done');
    await close();
    // Choices persist across a new renderer; search and keyboard selection still work.
    await loadWorkbenchPage(window, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?pr-summary&file-filters&extension-files`);
    await openPr();
    await pop();
    await click('File extensions');
    await expectValue("document.querySelector('[data-value=\".snap\"]')?.getAttribute('aria-selected')", 'true');
    await js("document.documentElement.classList.add('dark')");
    await capture('extensions-dark');
    await setViewport(window, 900, 740);
    await capture('extensions-laptop');
    await setViewport(window, 640, 800);
    await capture('extensions-narrow');
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    await setViewport(window, 1280, 800);
    await click('Done');
    await click('Clear');
    await wait('window.electronAPI.loadFileFilters().then(s=>!s.hiddenExtensions.length)');
    await click('Show hidden files');
    await close();
    if (await js("!document.querySelector('.changes-tree-pane')")) await js("document.querySelector('.changes-toolbar button').click()");
    await wait("[...document.querySelectorAll('.changes-file-tree')].some(e=>e.getClientRects().length)");
    await pop();
    await click('File extensions');
    await wait('!!document.querySelector(\'[aria-label="Search file extensions"]\')');
    await js('document.querySelector(\'[aria-label="Search file extensions"]\').focus()');
    await window.webContents.insertText('.ts');
    await wait("document.querySelectorAll('[data-slot=combobox-item]').length===1");
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await wait("window.electronAPI.loadFileFilters().then(s=>s.hiddenExtensions.includes('.ts'))");
    if (await js("!!document.querySelector('.file-extension-popup')")) await click('Done');
    await close();
    await clickControl(window.webContents, 'queue');
    await wait("[...document.querySelectorAll('.queue-row-main')].some(b=>b.textContent.includes('Introduce a bounded'))");
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await clickControl(window.webContents, 'openStack');
    await clickControl(window.webContents, 'commits');
    await wait("!!document.querySelector('.commit-row')");
    await pop();
    await click('File extensions');
    await wait("document.querySelector('[data-value=\".ts\"]')?.textContent.includes('0')");
    await capture('extensions-absent');
    await click('Done');
    await click('Clear');
    console.log('File filters browser checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    console.error(await js('document.body.innerText'));
    await capture('failure');
    app.exit(1);
  }
});

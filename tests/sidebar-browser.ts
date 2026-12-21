import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { captureStill, loadWorkbenchPage, reloadWorkbenchPage, waitFor, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { backgroundThrottling: false, partition: 'sidebar-layout-test' },
  });
  const js = async <T = unknown>(code: string): Promise<T> => {
    try {
      return (await win.webContents.executeJavaScript(code)) as T;
    } catch (error) {
      throw new Error(`Browser assertion failed: ${code}\n${String(error)}`);
    }
  };
  const wait = (code: string) => waitFor(win.webContents, code);
  const click = async (selector: string) => {
    const desktopToggle =
      (selector.includes('Collapse sidebar') || selector.includes('Expand sidebar')) &&
      (await js("!matchMedia('(max-width:850px)').matches"));
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    if (desktopToggle)
      await wait(
        `document.querySelector('.workbench-sidebar').dataset.collapsed === '${selector.includes('Collapse') ? 'true' : 'false'}'`
      );
    await wait(
      "document.querySelector('.workbench-sidebar').getAnimations({subtree:true}).every(a=>a.playState==='finished')"
    );
  };
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    const image = await captureStill(win);
    fs.mkdirSync('/tmp/gnosis-sidebar', { recursive: true });
    fs.writeFileSync('/tmp/gnosis-sidebar/' + name + '.png', image.toPNG());
  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw Error('Missing fixture URL');
    await loadWorkbenchPage(win, url + '?polish&keep-progress');
    win.webContents.setZoomFactor(1);
    await waitForWorkbenchQueue(win.webContents);
    await capture('expanded-light');
    const shortcut = () =>
      js(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', metaKey: window.electronAPI.platform === 'darwin', ctrlKey: window.electronAPI.platform !== 'darwin', bubbles: true }))`
      );
    await shortcut();
    await wait("document.querySelector('.workbench-sidebar').dataset.collapsed==='true'");
    await wait(
      "document.querySelector('.workbench-sidebar').getAnimations({subtree:true}).every(a=>a.playState==='finished')"
    );
    await shortcut();
    await wait("document.querySelector('.workbench-sidebar').dataset.collapsed==='false'");
    await wait(
      "document.querySelector('.workbench-sidebar').getAnimations({subtree:true}).every(a=>a.playState==='finished')"
    );
    await click('.sidebar-group-reviews .sidebar-group-toggle');
    assert.equal(
      await js("document.querySelector('.sidebar-group-reviews [aria-expanded]').getAttribute('aria-expanded')"),
      'false'
    );
    assert.equal(
      await js("document.querySelector('.sidebar-group-reviews [aria-current=page]').checkVisibility()"),
      false
    );
    assert.equal(await js("document.querySelector('.sidebar-current').textContent"), 'Review queue');
    await click('[aria-label="Collapse sidebar"]');
    // Tooltips open for keyboard focus, not for focus the app moves.
    await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab'}));document.querySelector('.workbench-sidebar [aria-label="Starred"]').focus()`);
    await wait("Array.from(document.querySelectorAll('[role=tooltip]')).some(el=>el.textContent==='Starred')");
    await click('.workbench-sidebar [aria-label="Starred"]');
    await wait("document.querySelector('.queue-toolbar h1').textContent==='Starred'");
    await click('[aria-label="Expand sidebar"]');
    assert.equal(
      await js("document.querySelector('.sidebar-group-reviews [aria-expanded]').getAttribute('aria-expanded')"),
      'false'
    );
    await capture('folded');
    // The reload helper tells the new document from the old one, so the reads below are of the reloaded page.
    await reloadWorkbenchPage(win, "document.querySelector('.sidebar-group-reviews [aria-expanded]')");
    assert.equal(
      await js("document.querySelector('.sidebar-group-reviews [aria-expanded]').getAttribute('aria-expanded')"),
      'false'
    );
    await click('.sidebar-group-reviews .sidebar-group-toggle');
    await click('.workbench-sidebar [aria-label="Review queue"]');
    // Create actual saved views through the fixture API, then refresh the shared queue.
    await js(
      `(async()=>{for(let i=0;i<24;i++)await window.electronAPI.workbenchViewAction({type:'create',name:i===0?'Release work needing my review':'Saved view '+(i+1)});document.querySelector('[aria-label="Refresh queue"]').click()})()`
    );
    await wait("document.querySelectorAll('.saved-view-row').length===24");
    // Views added elsewhere do not replace this tab's current destination.
    // Select one here before checking that the picker focuses its active entry.
    await click('.saved-view-link');
    await wait("document.querySelector('.saved-view-link').getAttribute('aria-current')==='page'");
    await capture('many-views');
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    await click('[aria-label="Collapse sidebar"]');
    await click('.sidebar-views-trigger');
    await wait("!!document.querySelector('.sidebar-views-popup .saved-view-link')");
    await wait("document.activeElement?.classList.contains('saved-view-link')");
    assert.equal(await js("document.activeElement.getAttribute('aria-current')"), 'page');
    // Opening the picker focuses its entry without a tooltip; the keyboard moving back to it shows one.
    await js(
      "const links=document.querySelectorAll('.sidebar-views-popup .saved-view-link');links[1].focus();window.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab'}));links[0].focus()"
    );
    await wait(
      "Array.from(document.querySelectorAll('[role=tooltip]')).some(el=>el.textContent.includes('Release work needing my review'))"
    );
    await capture('rail-picker');
    await click('.sidebar-views-popup .saved-view-link');
    await wait("!document.querySelector('.sidebar-views-popup')");
    await wait("document.querySelector('.queue-toolbar h1').textContent==='Release work needing my review'");
    await js("document.documentElement.classList.add('dark')");
    await capture('rail-dark');
    await click('[aria-label="Expand sidebar"]');
    await capture('expanded-dark');
    win.setSize(640, 740);
    await wait("document.querySelector('.workbench-sidebar').dataset.collapsed==='true'");
    await click('[aria-label="Expand sidebar"]');
    await wait('!!document.querySelector(\'.sidebar-popup[aria-label="Workspace navigation"]\')');
    await capture('narrow-navigation');
    await js('document.querySelector(\'.sidebar-popup [aria-label="Review queue"]\').focus()');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait("!document.querySelector('.sidebar-popup')");
    assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Expand sidebar');
    win.setSize(1280, 800);
    await wait("document.querySelector('.workbench-sidebar').dataset.collapsed==='false'");
    win.webContents.setZoomFactor(2);
    await wait('innerWidth <= 640');
    await capture('zoom');
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'), false);
    win.webContents.setZoomFactor(1);
    // Local work (docs/local-work.md): repositories with a linked clone, recent worktrees first, the rest folded.
    await loadWorkbenchPage(win, url + '?polish&local-work');
    await waitForWorkbenchQueue(win.webContents);
    await wait("document.querySelectorAll('.sidebar-group-local .local-work-repo').length===2");
    assert.equal(await js("document.querySelector('.sidebar-group-local .sidebar-group-toggle').textContent"), 'Local work');
    // Showing the section asks for a status pass.
    await wait("window.fixtureLocalWork.refreshes.includes('open')");
    const rows = () => js<string[]>("Array.from(document.querySelectorAll('.local-work-repo')[0].querySelectorAll('.local-work-worktree')).filter(el=>el.checkVisibility()).map(el=>el.querySelector('.local-work-folder').textContent)");
    // Rows go by folder, newest activity first; five show, and the detached agent folds.
    assert.deepEqual(await rows(), ['engine-wt/command-queue', 'engine-wt/fix-0', 'engine-wt/retry-limits', 'engine-wt/docs-refresh', 'engine']);
    assert.equal(await js("document.querySelector('[data-local-worktree$=\"/command-queue\"] .local-work-branch').textContent"), 'command-queue-backpressure');
    assert.equal(await js("document.querySelector('.local-work-more-toggle').textContent"), '1 more');
    assert.equal(await js("!!document.querySelector('[data-local-worktree$=\"/gone\"]')"), false, 'prunable worktrees are not listed');
    const queueRow = '[data-local-worktree$="/command-queue"]';
    assert.equal(await js(`document.querySelector('${queueRow} .local-work-ahead').textContent`), '3');
    assert.equal(await js(`!!document.querySelector('${queueRow} .local-work-dirty')`), true);
    await click('.local-work-more-toggle');
    assert.equal(await js("document.querySelector('[data-local-worktree$=\"/agent-7f3a\"] .local-work-state').textContent"), 'detached');
    assert.deepEqual((await rows()).slice(5), ['/private/tmp/agent-7f3a']);
    assert.equal(await js("document.querySelector('.local-work-more-toggle').textContent"), 'Show fewer');
    await capture('local-work');
    // Hide a worktree from its menu, then show it again.
    await js(`(()=>{const r=document.querySelector('${queueRow}').getBoundingClientRect();document.querySelector('${queueRow}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.x+20,clientY:r.y+10}))})()`);
    await wait("Array.from(document.querySelectorAll('.entry-menu-item')).some(el=>el.textContent==='Hide worktree')");
    await js("Array.from(document.querySelectorAll('.entry-menu-item')).find(el=>el.textContent==='Hide worktree').click()");
    await wait(`!document.querySelector('${queueRow}')`);
    assert.equal(await js("document.querySelector('.local-work-hidden').textContent"), '1 hidden · Show');
    await click('.local-work-hidden');
    await wait(`!!document.querySelector('${queueRow}')`);
    // Opening a worktree shows it in the workspace, beside the rail, whose Local work is the current destination.
    await click(queueRow);
    await wait("document.querySelector('.workbench-sidebar').dataset.mode==='rail'");
    assert.equal(await js("document.querySelector('.sidebar-local-trigger')?.getAttribute('aria-current')"), 'page');
    assert.deepEqual(
      await js("[...document.querySelectorAll('.workbench-sidebar [aria-current=page]')].map(e=>e.getAttribute('aria-label'))"),
      ['Local work'],
      'only Local work is current, not the list the worktree was opened from'
    );
    await wait("document.querySelector('[data-local-workspace]')?.dataset.localWorkspace==='/Users/dev/src/engine-wt/command-queue'");
    assert.equal(await js("document.querySelector('.local-workspace h1').textContent"), 'command-queue-backpressure');
    assert.equal(await js("document.activeElement === document.querySelector('.local-workspace h1')"), true, 'the worktree name takes focus');
    // Expanded over the worktree, only its row is current, and no folded group names another destination.
    await shortcut();
    await wait("document.querySelector('.workbench-sidebar').dataset.mode==='overlay'");
    assert.deepEqual(
      await js("[...document.querySelectorAll('.workbench-sidebar [aria-current=page]')].map(e=>e.dataset.localWorktree)"),
      ['/Users/dev/src/engine-wt/command-queue']
    );
    assert.equal(await js("document.querySelectorAll('.workbench-sidebar .sidebar-current').length"), 0);
    // Tabbing out of the panel closes it, so focus never sits under it.
    await js("document.querySelector('.local-workspace h1').focus()");
    await wait("document.querySelector('.workbench-sidebar').dataset.mode==='rail'");
    assert.equal(await js("document.activeElement === document.querySelector('.local-workspace h1')"), true);
    // Phase 2: the worktree's changes render in Changes. Branch scope by default, then Uncommitted.
    await wait("!!document.querySelector('.local-workspace .local-base-trigger')");
    await wait("document.querySelector('.local-workspace .changes-progress')?.textContent==='0 / 3 files viewed'");
    assert.equal(await js("document.querySelector('.local-base-name').textContent"), 'origin/main');
    assert.equal(await js("!!document.querySelector('.local-base-suggestion')"), true, 'the local parent branch is suggested');
    // Local Work starts on one file. Viewed & next still covers the full comparison.
    const deskRows = "document.querySelectorAll('#local-panel-changes .commit-stream-row')";
    const selectedFile = "document.querySelector('#local-panel-changes .commit-stream-row[data-active=true]')?.dataset.file";
    await wait(`${deskRows}.length===1 && !!${selectedFile} && !!document.querySelector('#local-panel-changes [data-viewed-next]')`);
    const firstFile = await js<string>(selectedFile);
    await click('#local-panel-changes [data-viewed-next]');
    await wait(`document.querySelector('.local-files-heading .changes-progress')?.textContent==='1 / 3 files viewed' && !!${selectedFile} && ${selectedFile}!==${JSON.stringify(firstFile)}`);
    const nextFile = await js<string>(selectedFile);
    await click('[aria-label="Continuous diff"]');
    await wait(`${deskRows}.length>1 && ${selectedFile}===${JSON.stringify(nextFile)}`);
    await click('[aria-label="Continuous diff"]');
    await wait(`${deskRows}.length===1 && ${selectedFile}===${JSON.stringify(nextFile)}`);
    await click('.local-files-heading button');
    await wait("document.activeElement===document.querySelector('#local-panel-changes .changes-tree-controls input')");
    await click('.local-files-heading button');
    await wait("document.querySelector('#local-panel-changes .changes-tree-controls').hidden");
    await js("Array.from(document.querySelectorAll('.local-workspace .stack-changes-switch button')).find(b=>b.textContent==='Uncommitted').click()");
    await wait("window.fixtureLocalWork.requests.at(-1).scope==='uncommitted'");
    await wait("document.querySelector('.local-workspace .changes-progress')?.textContent==='0 / 1 file viewed'");
    // Changes on disk are offered, never re-rendered under the reader.
    await js("window.fixtureLocalWork.state='disk-2';window.dispatchEvent(new Event('focus'))");
    await wait("!!document.querySelector('.local-on-disk')");
    // The diff before the edit, then Refresh: the same revision key, new contents (the file's change id moved).
    const diffText = "(()=>{const all=[];const c=r=>{for(const el of r.querySelectorAll('*'))if(el.shadowRoot){all.push(el.shadowRoot.textContent);c(el.shadowRoot);}};c(document.querySelector('.local-workspace'));return all.join('\\n');})()";
    assert.equal(await js(`${diffText}.includes('value35 = 37')`), false);
    await js("document.querySelector('.local-on-disk button').click()");
    await wait("!document.querySelector('.local-on-disk')");
    await wait(`${diffText}.includes('value35 = 37') && !${diffText}.includes('value35 = 36')`);
    // Iteration 3: Commits lists the branch's commits since the Branch base, newest first, the uncommitted work on top.
    await js("document.querySelector('#local-tab-commits').click()");
    const commitTitles = "JSON.stringify(Array.from(document.querySelectorAll('.local-commits .commit-row-title')).map(e=>e.textContent))";
    await wait(`${commitTitles}===JSON.stringify(['Uncommitted changes','Bound the command queue','Measure queue depth'])`);
    assert.deepEqual(await js('window.fixtureLocalWork.commitRequests.at(-1).base'), { kind: 'default' });
    // The newest commit opens with its message, as text, and its files.
    const commitFiles = "Array.from(document.querySelectorAll('.local-commits .commit-stream-row')).map(e=>e.dataset.file??'')";
    await wait(`document.querySelector('.local-commits .commit-detail-title h2')?.textContent==='Bound the command queue' && ${commitFiles}.some(f=>f.includes('src/queue.ts'))`);
    assert.equal(await js("document.querySelector('.local-commits .commit-message-body').textContent"), 'Drop new work once 64 commands wait.\n<b>Not markup</b> stays text.');
    await capture('local-commits');
    // Shift-click can extend the default selection before the first explicit pick. Working changes stay separate.
    await js("document.querySelectorAll('.local-commits [data-commit-id]')[1].dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))");
    await wait(`document.querySelectorAll('.local-commits .commit-entry[data-mark]').length===2 && ${commitFiles}.some(f=>f.includes('src/metrics.ts')) && ${commitFiles}.some(f=>f.includes('src/queue.ts'))`);
    assert.equal(await js("document.querySelector('.local-commits [data-local-uncommitted]').getAttribute('aria-pressed')"), 'false');
    // Another commit shows its own files.
    await js("Array.from(document.querySelectorAll('.local-commits .commit-row')).find(b=>b.textContent.includes('Measure queue depth')).click()");
    await wait(`document.querySelector('.local-commits .commit-detail-title h2')?.textContent==='Measure queue depth' && ${commitFiles}.some(f=>f.includes('src/metrics.ts')) && !${commitFiles}.some(f=>f.includes('src/queue.ts'))`);
    // The uncommitted row shows the Uncommitted scope.
    await click('.local-commits [data-local-uncommitted]');
    await wait(`document.querySelector('.local-commits .commit-detail-title h2')?.textContent==='Uncommitted changes' && ${commitFiles}.some(f=>f.includes('src/worker.ts')) && !${commitFiles}.some(f=>f.includes('src/metrics.ts'))`);
    assert.equal(await js('window.fixtureLocalWork.requests.at(-1).scope'), 'uncommitted');
    await js("document.querySelector('#local-tab-changes').click()");
    await click('.local-workspace-back');
    await wait("!document.querySelector('[data-local-workspace]') && !!document.querySelector('.queue-toolbar h1')");
    await wait(`document.activeElement === document.querySelector('${queueRow}')`);
    // Phase 3: PR #150's head branch is checked out with work GitHub does not have, so its row carries a local badge.
    const badge = '[data-local-pr-badge="https://github.com/klang/engine/pull/150"]';
    await wait(`!!document.querySelector('${badge}')`);
    assert.equal(await js(`document.querySelector('${badge}').textContent`), '2 unpushed · 1 uncommitted');
    assert.equal(await js("document.querySelectorAll('[data-local-pr-badge]').length"), 1, 'only the linked PR has a badge');
    // The badge opens the PR itself, in the local branch scope, compared from the PR's base.
    await js(`document.querySelector('${badge}').click()`);
    await wait("document.querySelector('.pr-local-scope')?.dataset.prLocalScope==='branch'");
    const linked = await js<{ path: string; base: { kind: string; number?: number } }>('window.fixtureLocalWork.requests.at(-1)');
    assert.equal(linked.path, '/Users/dev/src/engine-wt/fix-0');
    assert.deepEqual([linked.base.kind, linked.base.number], ['pr', 150]);
    assert.equal(await js("!!document.querySelector('main.local-workspace')"), false, 'one subject: the PR, not a separate local page');
    await wait("document.querySelector('.pr-local-scope .local-base-name')?.textContent==='main (PR #150)'");
    // Local lines take no comments: the actions are gone, and the toolbar says where comments go.
    await wait("!!document.querySelector('.pr-local-scope .changes-file-header, .pr-local-scope [data-viewed-next]')");
    assert.equal(await js("Array.from(document.querySelectorAll('.pr-local-scope button')).some(b=>b.textContent.trim()==='Comment'||b.hasAttribute('data-suggest-change'))"), false);
    assert.equal(await js("document.querySelector('.pr-local-scope .local-comments-off')?.textContent"), 'Comments: in the PR’s Changes');
    await capture('local-pr-scope');
    // The badge opened the PR's Worktree tab. Its Changes tab is the PR as GitHub has it: no local scopes there.
    const selectedTab = "document.querySelector('.pr-overview-tabs [aria-selected=true]')";
    await wait(`${selectedTab}?.hasAttribute('data-pr-worktree-tab')`);
    assert.equal(await js("!!document.querySelector('[data-pr-scope]')"), false, 'no PR scope switch');
    await js(`(()=>{const b=[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].find(b=>b.getBoundingClientRect().width&&b.querySelector('.pr-tab-label')?.dataset.label==='Changes');if(!b)throw Error('Missing tab Changes');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
    await wait(`${selectedTab}?.textContent.includes('Changes') && ![...document.querySelectorAll('[data-local-scope]')].some(b=>b.checkVisibility())`);
    await js("(()=>{const b=document.querySelector('[data-pr-worktree-tab]');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()");
    const pressedScope = "document.querySelector('.pr-local-scope [data-local-scope][aria-pressed=true]')?.dataset.localScope";
    await wait(`${pressedScope}==='branch'`);
    await js("document.querySelector('.pr-local-scope [data-local-scope=uncommitted]').click()");
    await wait(`document.querySelector('.pr-local-scope')?.dataset.prLocalScope==='uncommitted' && window.fixtureLocalWork.requests.at(-1).scope==='uncommitted' && ${pressedScope}==='uncommitted'`);
    // The worktree's sidebar row opens the same PR, on its Worktree tab.
    await js("document.querySelector('[data-slot=breadcrumb-list] button').click()");
    await wait("!!document.querySelector('.queue-toolbar h1') && !document.querySelector('.pr-local-scope')");
    await js(`document.querySelector('[data-local-worktree$="/fix-0"]').click()`);
    await wait("!!document.querySelector('.pr-local-scope') && document.querySelector('.pr-overview-tabs [aria-selected=true]')?.hasAttribute('data-pr-worktree-tab') && !document.querySelector('main.local-workspace')");
    assert.match(await js<string>("document.querySelector('.pr-overview-heading h1')?.textContent ?? ''"), /Fix reconnect handling/);
    // Phase 4: a saved local explanation shows the files changed since, and the files it left out with reasons.
    await loadWorkbenchPage(win, url + '?polish&local-work&local-explained');
    await wait(`!!document.querySelector('${queueRow}')`);
    await click(queueRow);
    await wait("Array.from(document.querySelectorAll('.local-workspace [role=tab]')).some(t=>t.textContent==='Explanation')");
    await js("Array.from(document.querySelectorAll('.local-workspace [role=tab]')).find(t=>t.textContent==='Explanation').click()");
    await wait("document.querySelector('.local-workspace-explanation .explanation-status')?.textContent.startsWith('Out of date with your working tree · 2 files changed')");
    await wait("!!document.querySelector('.local-workspace-explanation .explanation-left-out-files')");
    assert.equal(await js("document.querySelector('.explanation-left-out-files summary').textContent"), '3 files left out · 2 for privacy');
    assert.equal(await js("document.querySelectorAll('.explanation-left-out-files li[data-privacy]').length"), 2);
    // Update opens the Explain dialog first: files left out for privacy are listed, unchecked.
    await js("Array.from(document.querySelectorAll('.local-workspace-explanation .explanation-status button')).find(b=>b.textContent==='Regenerate').click()");
    await wait("document.querySelectorAll('.explanation-privacy li').length===3");
    assert.equal(await js("Array.from(document.querySelectorAll('.explanation-privacy input')).some(i=>i.checked)"), false);
    // Many worktrees: five recent rows, one fold, and the clone's ignored .claude/worktrees left out until shown.
    await loadWorkbenchPage(win, url + '?polish&local-work&local-work-many');
    await wait("document.querySelectorAll('.sidebar-group-local .local-work-repo').length===2");
    assert.equal((await rows()).length, 5);
    assert.equal(await js("document.querySelector('.local-work-more-toggle').textContent"), '23 more');
    assert.equal(await js("document.querySelector('.local-work-ignored').textContent"), '12 ignored · Show');
    await capture('local-work-many');
    await click('.local-work-ignored');
    await wait("document.querySelector('.local-work-ignored')?.textContent==='Hide 12 ignored'");
    assert.ok((await rows()).includes('engine/.claude/worktrees/agent-0'), 'a recent ignored worktree shows once asked');
    await click('.local-work-ignored');
    await wait("document.querySelector('.local-work-ignored')?.textContent==='12 ignored · Show'");
    // A repository folds from its heading (Left and Right on it too) and stays folded after a reload. The rail's Local
    // work picker shows the same section, folded the same way.
    await loadWorkbenchPage(win, url + '?polish&local-work');
    await waitForWorkbenchQueue(win.webContents);
    const tools = '.workbench-sidebar [data-local-repo="klang/tools"]';
    const toolsOpen = `document.querySelector('${tools} .local-work-repo-heading')?.getAttribute('aria-expanded')`;
    await wait(`!!document.querySelector('${tools} .local-work-worktree')`);
    await click(`${tools} .local-work-repo-heading`);
    await wait(`${toolsOpen}==='false' && !document.querySelector('${tools} .local-work-worktree')`);
    assert.equal(await js(`document.querySelector('${tools} .local-work-repo-count').textContent`), '1');
    assert.equal(await js("localStorage.getItem('gnosis-local-work-collapsed:v1')"), '["klang/tools"]');
    assert.ok(await js("!!document.querySelector('.workbench-sidebar [data-local-repo=\"klang/engine\"] .local-work-worktree')"), 'the other repository stays open');
    const key = (name: string) =>
      js(`(()=>{const h=document.querySelector('${tools} .local-work-repo-heading');h.focus();h.dispatchEvent(new KeyboardEvent('keydown',{key:'${name}',bubbles:true}))})()`);
    await key('ArrowRight');
    await wait(`${toolsOpen}==='true' && !!document.querySelector('${tools} .local-work-worktree')`);
    // With a modifier the keys are history's (Alt+Left goes back), not the heading's.
    await js(`(()=>{const h=document.querySelector('${tools} .local-work-repo-heading');h.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,bubbles:true}))})()`);
    assert.equal(await js(toolsOpen), 'true', 'Alt+Left leaves the repository open');
    await key('ArrowLeft');
    await wait(`${toolsOpen}==='false'`);
    await capture('local-work-collapsed');
    await loadWorkbenchPage(win, url + '?polish&local-work&keep-progress');
    await waitForWorkbenchQueue(win.webContents);
    await wait(`${toolsOpen}==='false' && !!document.querySelector('.workbench-sidebar [data-local-repo="klang/engine"] .local-work-worktree')`);
    await click('[aria-label="Collapse sidebar"]');
    await js("document.querySelector('.sidebar-local-trigger').click()");
    await wait("!!document.querySelector('.sidebar-local-popup [data-local-repo=\"klang/tools\"][data-collapsed]') && !document.querySelector('.sidebar-local-popup [data-local-repo=\"klang/tools\"] .local-work-worktree')");
    // The sidebar is part of the frame (lib/sidebar-layout.ts): a PR shows it as the icon rail, which expands over the
    // page, so the diff keeps its width. Choosing a destination goes there, and the queue comes back as it was.
    await loadWorkbenchPage(win, url + '?polish');
    await waitForWorkbenchQueue(win.webContents);
    await js("document.querySelectorAll('.queue-row-main')[1].click()");
    await wait("!!document.querySelectorAll('.queue-item')[1]?.classList.contains('is-selected')");
    const selectedTitle = await js<string>("document.querySelector('.queue-item.is-selected .queue-title').textContent");
    const queueTitle = await js<string>("document.querySelector('.queue-toolbar h1').textContent");
    await js("document.querySelector('.queue-item.is-selected .queue-row-main').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await wait("!!document.querySelector('.pr-summary-page')");
    await wait("document.querySelector('.workbench-sidebar').dataset.mode==='rail'");
    assert.equal(await js("document.querySelector('.workbench-sidebar').checkVisibility()"), true, 'a PR page shows the sidebar');
    assert.equal(await js("[...document.querySelectorAll('.app-titlebar .sidebar-toggle')].some(b=>b.checkVisibility())"), true, 'the toggle shows on a PR page');
    assert.equal(await js("document.querySelector('.workbench-sidebar [aria-label=\"Starred\"]').checkVisibility()"), true, 'the rail lists the destinations');
    await js("(()=>{const t=[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].find(t=>t.textContent.trim().startsWith('Changes'));t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));t.click()})()");
    const diffBox = "(()=>{const d=[...document.querySelectorAll('.pr-summary-page *')].find(e=>e.shadowRoot&&e.tagName==='DIFFS-CONTAINER'&&e.checkVisibility());if(!d)return '';const r=d.getBoundingClientRect();return Math.round(r.left)+':'+Math.round(r.width)})()";
    await wait(`!!${diffBox}`);
    const diffBefore = await js<string>(diffBox);
    await shortcut();
    await wait("document.querySelector('.workbench-sidebar').dataset.mode==='overlay'");
    await wait("document.querySelector('.workbench-sidebar').getAnimations({subtree:true}).every(a=>a.playState==='finished')");
    assert.equal(await js(diffBox), diffBefore, 'the expanded sidebar floats over the page: the diff keeps its place and width');
    await wait("!!document.activeElement?.closest('.workbench-sidebar')");
    await capture('pr-overlay');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait("document.querySelector('.workbench-sidebar').dataset.mode==='rail'");
    assert.equal(await js("!!document.querySelector('.pr-summary-page')"), true, 'Escape closes the sidebar, not the PR');
    assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Expand sidebar');
    assert.equal(await js(diffBox), diffBefore);
    // Each kind of page keeps its own state: the queue is still expanded.
    await click(`.workbench-sidebar [aria-label=${JSON.stringify(queueTitle)}]`);
    await wait("!document.querySelector('.pr-summary-page') && !!document.querySelector('.queue-list')?.checkVisibility()");
    assert.equal(await js("document.querySelector('.workbench-sidebar').dataset.mode"), 'push');
    assert.equal(await js("document.querySelector('.queue-item.is-selected .queue-title')?.textContent"), selectedTitle, 'the queue keeps its selection');
    // History goes back to the PR the rail left.
    await js("document.querySelector('.app-titlebar [aria-label=Back]').click()");
    await wait("!!document.querySelector('.pr-summary-page')");
    assert.equal(await js("document.querySelector('.workbench-sidebar').dataset.mode"), 'rail');
    // The rail's Local work picker opens a worktree as its row in the expanded sidebar does. A real pointer click:
    // closing the picker before the row's own handler ran once swallowed it, which a scripted click() never showed.
    await loadWorkbenchPage(win, url + '?polish&local-work');
    await waitForWorkbenchQueue(win.webContents);
    await click('[aria-label="Collapse sidebar"]');
    const press = async (selector: string) => {
      const point = await js<{ x: number; y: number }>(
        `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(r.x+Math.min(40,r.width/2)),y:Math.round(r.y+r.height/2)}})()`
      );
      win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
    };
    await press('.sidebar-local-trigger');
    await wait("!!document.querySelector('.sidebar-local-popup [data-local-worktree$=\"/command-queue\"]')");
    await press('.sidebar-local-popup [data-local-worktree$="/command-queue"]');
    await wait("document.querySelector('[data-local-workspace]')?.dataset.localWorkspace==='/Users/dev/src/engine-wt/command-queue'");
    await wait("!document.querySelector('.sidebar-local-popup')");
    await wait("document.activeElement === document.querySelector('.local-workspace h1')");
    await click('[aria-label="Expand sidebar"]');
    // Symbol review and changes since you viewed, on a worktree (docs/local-work.md): V walks the local diff's changed
    // symbols with Viewed progress; after an edit on disk, the symbol that changed reads Changed, the others keep their
    // ticks, and the lines changed since show purple, as on a PR's new revision. y goes to them.
    await loadWorkbenchPage(win, url + '?polish&local-work&local-symbols&tree-symbols');
    await waitForWorkbenchQueue(win.webContents);
    await js(
      "window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];" +
        "window.treeDecoration=n=>{const e=window.deepAll('[role=treeitem]').find(e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'')===n);return e?.querySelector('[data-item-section=decoration]')?.textContent.trim()??''};void 0"
    );
    // Diagnostics for a timed-out wait in this block: one JSON line, `[sidebar-diag]`, with what the page shows and
    // what the progress store holds for store.ts, and the last keys and progress changes.
    await js(
      "window.__diagEvents=[];document.addEventListener('keydown',e=>{window.__diagEvents.push({t:Math.round(performance.now()),key:e.key,target:(e.target&&e.target.tagName)||'',progress:document.querySelector('.local-workspace .changes-progress')?.textContent??''});window.__diagEvents=window.__diagEvents.slice(-10)},true);" +
        "window.__diag=()=>{const name=e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'');let progress={};try{const s=JSON.parse(localStorage.getItem('gnosis-file-progress:v1')||'{}');const pick=o=>Object.fromEntries(Object.entries(o||{}).filter(([k])=>k.includes('store.ts')));progress={aliases:pick(s.aliases),marks:pick(s.marks)}}catch(e){progress={error:String(e)}}" +
        "let a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;" +
        "return JSON.stringify({window:[innerWidth,innerHeight],progress:document.querySelector('.local-workspace .changes-progress')?.textContent??null,rows:window.deepAll('[role=treeitem]').map(e=>({name:name(e),level:e.getAttribute('aria-level'),expanded:e.getAttribute('aria-expanded'),selected:e.getAttribute('aria-selected'),lit:e.getAttribute('data-item-git-status'),decoration:e.querySelector('[data-item-section=decoration]')?.textContent.trim()??'',text:e.textContent.trim().slice(0,80)})),outlines:[...document.querySelectorAll('.local-workspace .diff-outline')].map(e=>e.textContent.trim().slice(0,160)),headers:[...document.querySelectorAll('.local-workspace .changes-file-header')].map(h=>h.textContent.trim().slice(0,60)+(h.querySelector('input[type=checkbox]')?.checked?' [viewed]':'')),active:a?(a.tagName+' '+(a.getAttribute&&(a.getAttribute('aria-label')||a.className||''))).slice(0,120):null,reviewTarget:[...document.querySelectorAll('.local-workspace [data-review-current],.local-workspace [aria-current=true]')].map(e=>e.textContent.trim().slice(0,60)),storeProgress:progress,viewedStore:[...(window.fixtureLocalWork.viewed?.values()??[])],events:window.__diagEvents,since:window.deepAll('[data-since-start]').map(e=>e.dataset.line),sinceNotes:[...document.querySelectorAll('.local-workspace .diff-gap-since,.local-workspace .diff-since-note-large')].map(e=>e.textContent.trim().slice(0,80))})};void 0"
    );
    const diagWait = async (code: string) => {
      try {
        await wait(code);
      } catch (error) {
        console.log('[sidebar-diag] ' + (await js<string>('window.__diag()').catch((e: unknown) => JSON.stringify({ diagFailed: String(e) }))));
        throw error;
      }
    };
    await click('.workbench-sidebar [data-local-worktree$="/command-queue"]');
    // Parenthesized: the checks below call methods on it, which would otherwise bind to the `''` fallback alone.
    const localProgress = "(document.querySelector('.local-workspace .changes-progress')?.textContent ?? '')";
    await diagWait(`${localProgress}.startsWith('0 / 6 files viewed')`);
    const selectStore = "window.deepAll('[role=treeitem]').find(e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'')==='store.ts')?.querySelector('[data-item-section=content]')";
    await diagWait(`!!${selectStore}`);
    await js(`${selectStore}.click()`);
    // The worktree's diff has the PR's structure: the outline names removed symbols too, from the old side.
    await diagWait("[...document.querySelectorAll('.local-workspace .diff-outline-summary')].some(e=>e.textContent==='Changes 3 functions')");
    await diagWait("window.treeDecoration('gone')!==''");
    await js("document.querySelector('.local-workspace .commit-diff-stream').focus()");
    // Each V ticks an item (or a file without symbols): the progress or a row's tick changes before the next press.
    const reviewState = `${localProgress} + '|' + window.deepAll('[role=treeitem]').map(e=>(e.querySelector('[data-item-section=decoration]')?.textContent??'')+(e.getAttribute('data-item-git-status')??'')).join(',') + '|' + [...document.querySelectorAll('.local-workspace .diff-outline')].map(e=>e.textContent).join(',')`;
    for (let i = 0; i < 40 && !(await js<boolean>(`${localProgress}.startsWith('6 / 6')`)); i++) {
      const before = await js<string>(reviewState);
      await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'v',bubbles:true,composed:true}))");
      await diagWait(`${reviewState} !== ${JSON.stringify(before)}`);
    }
    await diagWait(`${localProgress}.startsWith('6 / 6 files viewed')`);
    // A file whose last item V ticked is Viewed, and the tree folds its symbol rows once the walk moves on (as for a
    // PR, tests/tree-symbols-browser.ts): its row says Viewed, and its chevron shows the ticks.
    await diagWait("window.treeDecoration('store.ts')==='Viewed'");
    const expandStore =
      "(()=>{const r=window.deepAll('[role=treeitem]').find(e=>(e.getAttribute('aria-label')||'').replace(/[\\u2061-\\u2064\\u200b\\u200c]/g,'')==='store.ts');if(r&&r.getAttribute('aria-expanded')!=='true')r.querySelector('[data-item-section=icon]').click()})()";
    await js(expandStore);
    await diagWait("window.treeDecoration('added')==='✓'");
    // What was viewed is kept by blob SHA in the app's storage (here, the fixture's), never in the worktree.
    await diagWait("[...window.fixtureLocalWork.viewed.values()].some(e=>e.path==='src/symbols/store.ts'&&e.sha==='c'.repeat(40)&&e.kept)");
    // store.ts is edited on disk: only `added` changes.
    await js("window.fixtureLocalWork.state='disk-2';window.dispatchEvent(new Event('focus'))");
    await diagWait("!!document.querySelector('.local-on-disk')");
    await js("document.querySelector('.local-on-disk button').click()");
    await diagWait(`!document.querySelector('.local-on-disk') && ${localProgress}.includes('changed')`);
    // The edit opens the file again; its rows show once it is expanded.
    await js(expandStore);
    await diagWait("window.treeDecoration('added').includes('Changed')");
    // An unchanged symbol keeps its tick (carried over); the rows render together, so they read at once.
    assert.equal(await js("window.treeDecoration('flush')"), '✓', 'an unchanged symbol keeps its tick');
    assert.equal(await js("window.treeDecoration('gone')"), '✓');
    // The diff stream mounts the files near the reading position: open store.ts, as the reader would, to show it.
    await js(`${selectStore}.click()`);
    await diagWait("[...document.querySelectorAll('.local-workspace .changes-file-header')].some(h=>h.textContent.includes('store.ts'))");
    await diagWait("window.deepAll('[data-since-start]').some(e=>e.dataset.line==='47')");
    assert.ok(await js("[...document.querySelectorAll('.local-workspace .diff-gap-since')].some(e=>e.textContent.includes('Changed since you viewed'))"));
    await js("document.querySelector('.local-workspace .commit-diff-stream').focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'y',bubbles:true,composed:true}))");
    await diagWait("(()=>{const e=window.deepAll('[data-since-start]').find(e=>e.dataset.line==='47');const r=e?.getBoundingClientRect();return !!r&&r.top>=0&&r.bottom<=innerHeight})()");
    await capture('local-since-viewed');
    // Diff parity: a worktree explanation's diff, pinned to the bytes it was written from, marks the same lines. The
    // fixture's explanation covers store.ts after the edit; the reader viewed the version before it.
    await loadWorkbenchPage(win, url + '?polish&local-work&local-symbols&tree-symbols&local-explained');
    await waitForWorkbenchQueue(win.webContents);
    await js("window.deepAll=(s,r=document)=>r?[...r.querySelectorAll(s),...[...r.querySelectorAll('*')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(s,e.shadowRoot))]:[];void 0");
    await click('.workbench-sidebar [data-local-worktree$="/command-queue"]');
    await wait(`${localProgress}.startsWith('0 / 6 files viewed')`);
    await wait(`!!${selectStore}`);
    await js(`${selectStore}.click()`);
    await wait("[...document.querySelectorAll('.local-workspace .changes-file-header')].some(h=>h.textContent.includes('store.ts'))");
    await js("[...document.querySelectorAll('.local-workspace .changes-file-header')].find(h=>h.textContent.includes('store.ts')).querySelector('input[type=checkbox]').click()");
    await wait("[...window.fixtureLocalWork.viewed.values()].some(e=>e.path==='src/symbols/store.ts'&&e.kept)");
    await js("window.fixtureLocalWork.state='disk-2';window.dispatchEvent(new Event('focus'))");
    await wait("!!document.querySelector('.local-on-disk')");
    await js("document.querySelector('.local-on-disk button').click()");
    await wait("!document.querySelector('.local-on-disk')");
    await js("Array.from(document.querySelectorAll('.local-workspace [role=tab]')).find(t=>t.textContent==='Explanation').click()");
    await wait("window.deepAll('[data-since-start]',document.querySelector('.local-workspace-explanation')).some(e=>e.dataset.line==='47')");
    assert.equal(await js("document.querySelector('.local-workspace-explanation .review-local-note')?.textContent"), 'Comments and reviews: PRs only');
    await capture('local-explanation-since-viewed');
    console.log(
      'Sidebar passed: section and rail persistence, the rail Local work picker, the rail on PR and worktree pages, overlay, queue state, navigation, saved-view picker, large lists, themes, narrow layout, keyboard focus, zoom, Local work, PR link, repository folding, local symbol review and since-viewed lines.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure');
    win.webContents.setZoomFactor(1);
    app.exit(1);
  }
});

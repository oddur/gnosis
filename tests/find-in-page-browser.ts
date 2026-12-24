import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, type WebContents } from 'electron';
import { attachFindBar } from '../src/find-bar';
import { clickControl } from './workbench-controls';
import {
  captureStill,
  loadWorkbenchPage,
  screenshotsEnabled,
  setViewport,
  settleStill,
  waitDiffLayout,
  waitFor,
  waitForWorkbenchQueue,
  waitSettled,
} from './workbench-ready';

/**
 * Find on this screen (⌘F; lib/find-in-page.ts). The app's find bar (src/find-bar.ts) runs in this main process over
 * the fixture window, with the app's preloads: the bar's own, and the page's find API through a fixture preload. The
 * search is Chromium's find in page.
 *
 * Covers: ⌘F opens the bar and focuses its field; typing finds text in the queue and inside a diff's shadow root, with
 * the count; Enter and ⇧Enter step; Esc closes and clears; ⌘F again selects the field's text; ⌘F works over a dialog,
 * which stays open; a match in a Changes file the stream has not mounted is reached and scrolled into view; ⌘W in the
 * bar goes to the tabs, not the window; and ⌘F with focus inside an interactive explanation's iframe opens the bar.
 */
const TARGET = 'zz/far-target.ts';

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'find-page-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const bar = attachFindBar(win, {
    preload: path.join(__dirname, 'find-bar-preload.cjs'),
    load: (view) => view.webContents.loadURL(new URL('/tests/fixtures/find-bar.html', process.env.GNOSIS_WORKBENCH_URL).href),
    devTools: false,
    // The fixture page's platform is macOS (tests/fixtures/workbench.tsx), so the find keys are ⌘ on every runner.
    mac: true,
  });
  const page = win.webContents;
  // What main sends the page, for the checks on the keys main forwards.
  const sent: string[] = [];
  const send = page.send.bind(page);
  page.send = (channel: string, ...args: unknown[]) => {
    sent.push(channel);
    send(channel, ...args);
  };
  // Every result Chromium reports, for the failure output.
  const results: string[] = [];
  page.on('found-in-page', (_event, r) => {
    results.push(`${r.requestId}:${r.activeMatchOrdinal}/${r.matches}${r.finalUpdate ? '' : '~'}`);
    if (results.length > 40) results.shift();
  });
  const barContents = (): WebContents => {
    const contents = bar.contents();
    if (!contents) throw new Error('The find bar has no view yet');
    return contents;
  };
  const js = <T = unknown>(contents: WebContents, code: string) =>
    contents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 300) + ': ' + String(error));
    }) as Promise<T>;
  const pageDump = `JSON.stringify({find: window.__gnosisSettled?.settled('find'), rows: [...document.querySelectorAll('.commit-stream-row')].map(r => r.dataset.file),
    scrollTop: document.querySelector('.commit-diff-stream')?.scrollTop, dialog: !!document.querySelector('[role=dialog][data-state=open]'), focus: document.activeElement?.outerHTML.slice(0, 120)})`;
  const barDump = `JSON.stringify({bar: !!document.querySelector('[data-find-bar]'), value: document.querySelector('[data-find-input]')?.value,
    label: document.querySelector('[data-find-count]')?.textContent, notes: document.querySelector('[data-find-notes]')?.textContent,
    focus: document.activeElement?.outerHTML.slice(0, 120), hasFocus: document.hasFocus()})`;
  const wait = (expression: string, label: string) => waitFor(page, expression, { label, dump: pageDump, timeoutMs: 30_000 });
  const waitBar = (expression: string, label: string) => waitFor(barContents(), expression, { label, dump: barDump, timeoutMs: 30_000 });
  const label = `document.querySelector('[data-find-count]')?.textContent`;
  /** A key through native input, as the reader presses it. The fixture page's platform is macOS, so ⌘ everywhere. */
  const press = (contents: WebContents, keyCode: string, modifiers: ('meta' | 'shift')[] = []) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  };
  /** Polls main's own state until `check` holds; the backstop fails with the page's state. */
  const until = async (check: () => boolean, what: string) => {
    const deadline = Date.now() + 30_000;
    while (!check()) {
      if (Date.now() > deadline)
        throw new Error(`Timed out waiting for ${what}\nSent to the page: ${sent.slice(-12).join(' ')}\n${await js<string>(page, pageDump)}`);
      await new Promise((resolve) => setTimeout(resolve, 25)); // timing-ok: poll
    }
  };
  /** ⌘F in the page: the bar shows, with its field focused. */
  const openBar = async () => {
    page.focus();
    press(page, 'f', ['meta']);
    await until(() => bar.visible() && !!bar.contents(), '⌘F to show the find bar');
    await waitBar("document.activeElement?.matches('[data-find-input]')", 'the field has focus');
  };
  /** Esc in the bar: it hides, and the page ends the search. */
  const closeBar = async () => {
    press(barContents(), 'Escape');
    await until(() => !bar.visible(), 'Esc to hide the find bar');
    await wait("import('/lib/find-controller.ts').then(m=>!m.findStore.get())", 'no query in effect after Esc');
    await waitSettled(page, 'find');
  };
  /** Types a query as one change of the field, then waits for the search to settle and the bar to show it. */
  const search = async (text: string, expected: RegExp) => {
    await js(
      barContents(),
      `(()=>{const input=document.querySelector('[data-find-input]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
    await waitSettled(page, 'find', 30_000);
    await waitBar(`${String(expected)}.test(${label})`, `the count matches ${String(expected)}`);
  };
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'gnosis-find-in-page');
  /** The page with the bar drawn over it where the window shows it: they are two web contents. */
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    const under = await captureStill(win);
    const over = await barContents().capturePage();
    const bounds = bar.bounds();
    if (!bounds) return;
    const png = await js<string>(
      page,
      `(async()=>{const load=s=>new Promise((r,f)=>{const i=new Image();i.onload=()=>r(i);i.onerror=f;i.src=s});
        const [a,b]=await Promise.all([load(${JSON.stringify(under.toDataURL())}),load(${JSON.stringify(over.toDataURL())})]);
        const c=document.createElement('canvas');c.width=a.width;c.height=a.height;const g=c.getContext('2d');g.drawImage(a,0,0);
        const s=a.width/innerWidth;g.drawImage(b,${bounds.x}*s,${bounds.y}*s,${bounds.width}*s,${bounds.height}*s);return c.toDataURL('image/png')})()`
    );
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png.split(',')[1], 'base64'));
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&find-in-page`);
    await setViewport(win, 1280, 800);
    await waitForWorkbenchQueue(page);

    // ⌘F opens the bar; typing finds text in the queue.
    await openBar();
    await search('transport shutdown', /^\d+ of \d+$/);

    // ⌘W with the field focused goes to the tabs, as in the page; the menu's Close Window does not get it.
    const shortcuts = sent.filter((channel) => channel === 'workspace-shortcut').length;
    press(barContents(), 'w', ['meta']);
    await until(() => sent.filter((channel) => channel === 'workspace-shortcut').length > shortcuts, '⌘W in the bar to reach the tabs');
    assert.equal(win.isDestroyed(), false, '⌘W in the bar did not close the window');

    // ⌘F again, with the bar open, selects the field's text.
    page.focus();
    press(page, 'f', ['meta']);
    await waitBar(
      "(()=>{const i=document.querySelector('[data-find-input]');return document.activeElement===i&&i.selectionStart===0&&i.selectionEnd===i.value.length})()",
      '⌘F selected the field'
    );

    // Esc closes the bar and ends the search.
    await closeBar();

    // Inside a diff's shadow root, in Changes: three matches, and Enter and ⇧Enter step through them.
    await js(page, "[...document.querySelectorAll('.queue-row-main')].find(e=>e.textContent.includes('Fix reconnect')).click()");
    await clickControl(page, 'openPr');
    await clickControl(page, 'changes');
    await wait("!!document.querySelector('.commit-diff-stream .commit-stream-row')", 'the Changes stream');
    await waitSettled(page, 'diff-stream');
    assert.equal(await js(page, `!!document.querySelector('.commit-stream-row[data-file=${JSON.stringify(TARGET)}]')`), false, 'The last file is not mounted yet');
    await openBar();
    await search('zebraquartz', /^[123] of 3$/);
    // Chromium starts at the first match from where the page is; each step moves one on, wrapping at the end.
    const first = Number((await js<string>(barContents(), label)).split(' ')[0]);
    // For the failure output: what changes in the file's DOM while the steps run (a change under the active match
    // makes Chromium lose its place).
    await js(page, `(()=>{window.__mutations=[];const row=document.querySelector('.commit-stream-row[data-file="src/find/a-probe.ts"]');
      const note=(where)=>(list)=>{for(const m of list){if(window.__mutations.length>30)return;const t=m.target;
        window.__mutations.push(where+':'+m.type+':'+(t.nodeType===1?t.localName+'.'+[...t.classList].slice(0,2).join('.')+(t.dataset?.line!==undefined?'#'+t.dataset.line:''):'#text')+(m.attributeName?'@'+m.attributeName:'')+' +'+m.addedNodes.length+' -'+m.removedNodes.length)}};
      const opts={subtree:true,childList:true,characterData:true,attributes:true};
      new MutationObserver(note('row')).observe(row,opts);
      for(const h of row.querySelectorAll('diffs-container'))if(h.shadowRoot)new MutationObserver(note('shadow')).observe(h.shadowRoot,opts);})()`);
    const after = (n: number, by: number) => ((n - 1 + by + 3) % 3) + 1;
    press(barContents(), 'Return');
    await waitBar(`${label}==='${after(first, 1)} of 3'`, 'Enter went to the next match');
    press(barContents(), 'Return');
    await waitBar(`${label}==='${after(first, 2)} of 3'`, 'Enter went to the match after it');
    press(barContents(), 'Return', ['shift']);
    await waitBar(`${label}==='${after(first, 1)} of 3'`, '⇧Enter went back');
    await waitSettled(page, 'find');
    await capture('find-bar-diff');

    // The query typed on another tab, with the stream hidden: back on Changes, the stream plans for it and mounts the
    // far file, and Enter reaches it.
    await clickControl(page, 'conversation');
    await wait("!document.querySelector('.commit-diff-stream')?.checkVisibility()", 'Changes hidden');
    await search('farAwayNeedle', /^No matches$/);
    assert.equal(await js(page, `!!document.querySelector('.commit-stream-row[data-file=${JSON.stringify(TARGET)}]')`), false, 'The hidden stream mounted nothing');
    await clickControl(page, 'changes');
    await wait(`!!document.querySelector('.commit-stream-row[data-file=${JSON.stringify(TARGET)}]')`, 'the shown stream mounts the far file for the query');
    press(barContents(), 'Return');
    await waitSettled(page, 'find', 30_000);
    await waitBar(`${label}==='1 of 1'`, 'Enter reached the far match');

    // A match in a file the stream has not mounted: the find mounts it, counts it and scrolls it into view.
    await search('farAwayNeedle', /^1 of 1$/);
    await waitSettled(page, 'diff-stream');
    await waitDiffLayout(page);
    await wait(
      `(()=>{const row=document.querySelector('.commit-stream-row[data-file=${JSON.stringify(TARGET)}]');if(!row)return false;
        const line=[...row.querySelectorAll('diffs-container')].flatMap(h=>[...(h.shadowRoot?.querySelectorAll('[data-line]')??[])]).find(l=>l.textContent.includes('farAwayNeedle'));
        if(!line)return false;const r=line.getBoundingClientRect(),v=document.querySelector('.commit-diff-stream').getBoundingClientRect();return r.top>=v.top&&r.bottom<=v.bottom})()`,
      'the far match is mounted and in view'
    );
    await capture('find-bar-far');

    // In the dark theme, over an open dialog: ⌘F shows the bar, and the dialog stays open behind it.
    await js(page, "document.documentElement.classList.add('dark')");
    page.focus();
    press(page, 'k', ['meta']);
    await wait("!!document.querySelector('[role=dialog][data-state=open]')", 'the command palette');
    await openBar();
    await waitBar("document.documentElement.classList.contains('dark')", 'the bar follows the dark theme');
    await capture('find-bar-dark-dialog');
    await closeBar();
    assert.equal(await js(page, "!!document.querySelector('[role=dialog][data-state=open]')"), true, 'The dialog is still open');

    // ⌘F with focus inside an interactive explanation's iframe: its keys never reach the app's page, so main takes them.
    page.focus();
    press(page, 'Escape');
    await wait("!document.querySelector('[role=dialog][data-state=open]')", 'the command palette closed');
    await js(page, "document.documentElement.classList.remove('dark')");
    await clickControl(page, 'queue');
    await js(page, "document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await clickControl(page, 'openExplanation');
    await wait("!!document.querySelector('button[data-explore-explainer=open]')", 'the explanation with a saved interactive explanation');
    await js(page, "(()=>{const b=document.querySelector('button[data-explore-explainer=open]');b.scrollIntoView();b.click()})()");
    await wait("!!document.querySelector('.review-tool-slot iframe')", 'the interactive explanation');
    const frameOf = () => page.mainFrame.framesInSubtree.find((frame) => frame !== page.mainFrame && frame.url === 'about:srcdoc');
    await until(() => !!frameOf(), "the interactive explanation's frame");
    page.focus();
    await js(page, "document.querySelector('.review-tool-slot iframe').focus()");
    // Focus a part of the frame's document, and poll until the frame reports it has focus.
    const frameFocus = "(()=>{if(document.readyState==='loading')return 'loading';document.body.tabIndex=-1;document.body.focus();return document.hasFocus()?'focused':'not focused'})()";
    for (const deadline = Date.now() + 30_000; ; ) {
      const state = await frameOf()?.executeJavaScript(frameFocus).catch(String);
      if (state === 'focused') break;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for focus inside the interactive explanation's frame: ${String(state)}\n${await js<string>(page, pageDump)}`);
      await new Promise((resolve) => setTimeout(resolve, 25)); // timing-ok: poll
    }
    assert.equal(await js(page, "document.activeElement?.localName"), 'iframe', "The page's focus is the iframe");
    press(page, 'f', ['meta']);
    await until(() => bar.visible() && !!bar.contents(), '⌘F in the iframe to show the find bar');
    await waitBar("document.activeElement?.matches('[data-find-input]')", 'the field has focus');
    await closeBar();

    // A reload with a query in the bar: the bar hides, its field and count go empty, and focus goes back to the page.
    await openBar();
    await search('transport', /\d+ of \d+|No matches/);
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary&find-in-page`);
    await until(() => !bar.visible(), 'the reload to hide the find bar');
    await waitBar(`document.querySelector('[data-find-input]')?.value==='' && !${label}`, 'the field and the count are empty');
    await until(() => !barContents().isFocused() && page.isFocused(), 'focus to leave the hidden bar for the page');
    console.log('Find in page browser checks passed.');
  } catch (error) {
    console.error(error);
    console.error(`Find results, oldest first: ${results.join(' ')}`);
    console.error(`Mutations: ${await js<string>(page, "JSON.stringify(window.__mutations??null)").catch(String)}`);
    await capture('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

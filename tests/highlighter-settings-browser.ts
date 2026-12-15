import { captureStill, loadWorkbenchPage, waitFor, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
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
  const wait = (code: string) => waitFor(win.webContents, code);
  const active = () => js<string>("import('/lib/diff-highlighter.ts').then(m=>m.DIFF_HIGHLIGHTER)");
  const openSettings = async () => {
    await wait("!!document.querySelector('.workspace-menu-trigger')");
    await js(chooseWorkspaceMenuItem('[aria-label="Settings"]'));
    await wait("!!document.querySelector('[data-workspace-active=true] .settings-workbench [role=tab]')");
    await js(
      "[...document.querySelectorAll('.settings-workbench [role=tab]')].find(t=>t.textContent==='Appearance').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))"
    );
    await wait("!!document.querySelector('#settings-diff-highlighter')");
  };
  const choose = (value: string) => js(`window.selectOption('#settings-diff-highlighter',${JSON.stringify(value)})`);
  const shots = path.resolve('.impeccable/review/highlighter-settings');
  const capture = async (name: string) => {
    await wait("!document.querySelector('[data-slot=combobox-content][data-open]')");
    await wait(`innerWidth===${win.getContentSize()[0]}`);
    // A zoom step and back forces a full relayout and repaint before the capture; each step is waited on.
    const ratio = await js<number>('devicePixelRatio');
    win.webContents.setZoomFactor(1.01);
    await wait(`devicePixelRatio!==${ratio}`);
    win.webContents.setZoomFactor(1);
    await wait(`devicePixelRatio===${ratio}`);
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    await js("document.querySelector('#settings-diff-highlighter-restart').scrollIntoView({block:'nearest'})");
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());

  };
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    assert.ok(url);
    await loadWorkbenchPage(win, url);
    await openSettings();
    assert.equal(await active(), 'shiki-js');
    assert.equal(await js("document.querySelector('#settings-diff-highlighter').value"), 'shiki-js');
    // Exercise an already initialized backend: selecting the other engine must not dispose it.
    await js("import('/tests/fixtures/highlighter-settings.ts').then(m=>m.loadSelectedHighlighter())");
    await wait("!!document.querySelector('.settings-preview [data-code-theme]')");
    const font = await js<string>("document.querySelector('#settings-code-font').value");
    const next = font === 'fira-code' ? 'jetbrains-mono' : 'fira-code';
    await js(`window.selectOption('#settings-code-font',${JSON.stringify(next)})`);
    await wait(`window.electronAPI.loadPreferences().then(p=>p.codeFont===${JSON.stringify(next)})`);
    await wait("!!document.querySelector('.settings-footer button:not(:last-child):enabled')");
    await js("document.querySelector('.settings-changed').click()");
    await wait("!!document.querySelector('.settings-results section button')");
    await js("document.querySelector('.settings-results section button').click()");
    await wait("!!document.querySelector('.settings-preview [data-code-theme]')");
    await js("document.querySelector('.settings-footer button').click()");
    await wait(`document.querySelector('#settings-code-font').value===${JSON.stringify(font)}`);
    await js("document.querySelector('.workspace-tab:not([data-active=true]) [role=tab]').click()");
    await wait("!!document.querySelector('.workspace-menu-trigger') && !document.querySelector('.settings-workbench').checkVisibility()");
    await openSettings();
    assert.equal(await js("document.querySelectorAll('.workspace-tab[data-tab-id=settings]').length"), 1);

    await choose('highlights');
    await wait("window.electronAPI.loadPreferences().then(p=>p.diffHighlighter==='highlights')");
    await wait("document.querySelector('#settings-diff-highlighter-restart')?.textContent.includes('Saved.')");
    assert.equal(await active(), 'shiki-js');
    assert.equal(
      await js("import('/tests/fixtures/highlighter-settings.ts').then(m=>m.getHighlighterType())"),
      'shiki-js'
    );
    await capture('light');
    await js("document.documentElement.classList.add('dark')");
    win.setSize(800, 700);
    await capture('dark-narrow');
    assert.equal(
      await js(
        "document.querySelector('[role=dialog]').scrollWidth > document.querySelector('[role=dialog]').clientWidth"
      ),
      false
    );
    await loadWorkbenchPage(win, url);
    await openSettings();
    assert.equal(await active(), 'highlights');
    assert.equal(await js("document.querySelector('#settings-diff-highlighter').value"), 'highlights');
    assert.equal(
      await js("import('/tests/fixtures/highlighter-settings.ts').then(m=>m.loadSelectedHighlighter())"),
      'highlights'
    );
    // A failed save cannot claim the change is saved or switch the active backend.
    await js(
      "window.realSave=window.electronAPI.savePreferences; window.electronAPI.savePreferences=()=>Promise.reject(Error('Disk full')); void 0"
    );
    await choose('shiki-js');
    await wait("document.querySelector('[role=dialog]')?.textContent.includes('Your changes have not been saved')");
    assert.equal(
      await js("document.querySelector('#settings-diff-highlighter-restart').textContent.includes('Saved.')"),
      false
    );
    assert.equal(await active(), 'highlights');
    await js(
      "window.electronAPI.savePreferences=window.realSave; [...document.querySelectorAll('button')].find(b=>b.textContent.includes('Retry saving')).click()"
    );
    await wait("window.electronAPI.loadPreferences().then(p=>p.diffHighlighter==='shiki-js')");
    await loadWorkbenchPage(win, url);
    await openSettings();
    assert.equal(await active(), 'shiki-js');
    console.log(
      'Highlighter settings passed: persistence, startup selection, safe deferred switching, save failure/retry, light/dark and narrow layout.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

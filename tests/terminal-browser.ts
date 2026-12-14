import {
  loadWorkbenchPage,
  setViewport,
  waitFor,
  waitForWorkbenchQueue,
  waitSettled,
  screenshotsEnabled,
  captureStill,
  settleStill,
} from './workbench-ready';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { createChildProcessRegistry } from '../lib/child-processes';
import { createTerminalService } from '../src/terminal-service';
import { createLocalWorkChanges } from '../src/local-work-changes';
import { pathFileKinds } from '../lib/file-kinds';
import { terminalEnvironment } from '../lib/terminal-env';
import type { LocalWorkRepo } from '../lib/local-work';
import type { LocalChangesRequest } from '../lib/local-work-base';
import type { PrFileRequest } from '../lib/pr-changes';

/**
 * The worktree terminal (docs/terminal.md), with real shells: the app's terminal service and its node-pty host
 * (src/terminal-host.ts, built beside this suite) run in this main process, on a synthetic repository with a linked
 * worktree. The fixture page reaches them through a small preload, as the app's preload does. Covers: the drawer opens
 * with ⌃` and focuses the shell; `echo` prints; the shell runs in the worktree; Escape stays in the shell; closing and
 * opening the drawer keeps the output; a command that writes a file refreshes Changes; Open in terminal asks which app.
 */
const REPO = 'klang/terminal-lab';
const windows = process.platform === 'win32';

function syntheticRepository() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-terminal-suite-')));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Gnosis Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Gnosis Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  git(root, 'init', '--bare', '-b', 'main', 'origin.git');
  git(root, 'clone', '-q', path.join(root, 'origin.git'), 'clone');
  const clone = path.join(root, 'clone');
  fs.mkdirSync(path.join(clone, 'src'));
  fs.writeFileSync(path.join(clone, 'src', 'app.ts'), 'export const answer = 41;\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'Start');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
  git(clone, 'remote', 'set-head', 'origin', 'main');
  const folder = path.join(root, 'work');
  git(clone, 'worktree', 'add', '-q', '-b', 'terminal-work', folder);
  // One change on the branch, so Changes has a file before the shell writes another.
  fs.writeFileSync(path.join(folder, 'src', 'app.ts'), 'export const answer = 42;\n');
  return { root, clone, folder };
}

void app.whenReady().then(async () => {
  const { root, clone, folder } = syntheticRepository();
  const registry = createChildProcessRegistry();
  const known = (repo: unknown, value: unknown) => {
    if (repo === REPO && typeof value === 'string' && path.resolve(value) === folder) return folder;
    throw new Error('This worktree is not listed under Local work. Refresh Local work and try again.');
  };
  // A plain shell, so the prompt and its profile are the same on every runner.
  const terminals = createTerminalService({
    script: path.join(__dirname, 'terminal-host.cjs'),
    ptyModule: path.resolve('node_modules/node-pty'),
    registry,
    worktree: known,
    shell: () =>
      windows ? { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile'] } : { file: '/bin/sh', args: [] },
    env: () => ({ ...terminalEnvironment(process.env), PS1: '$ ' }),
  });
  terminals.register(ipcMain);
  const localChanges = createLocalWorkChanges({
    listed: (repo, value) => repo === REPO && path.resolve(value) === folder,
  });
  ipcMain.handle('fixture-local-changes', async (_event, request: LocalChangesRequest) => {
    const changes = await localChanges.read({ ...request, path: known(request.repo, request.path) });
    return {
      ...changes,
      fileKinds: Object.fromEntries(changes.files.map((file) => [file.path, pathFileKinds(file.path)])),
    };
  });
  ipcMain.handle(
    'fixture-local-state',
    async (_event, repo: string, value: string) => (await localChanges.fingerprint(known(repo, value))).state
  );
  ipcMain.handle('fixture-local-bases', (_event, repo: string, value: string) =>
    localChanges.bases(known(repo, value))
  );
  ipcMain.handle('fixture-local-file', (_event, request: PrFileRequest) =>
    localChanges.file({ ...request, afterOnly: false })
  );

  const repo: LocalWorkRepo = {
    repo: REPO,
    clonePath: clone,
    remote: 'origin',
    defaultBranch: 'origin/main',
    worktrees: [
      { path: clone, branch: 'main', main: true, detached: false },
      {
        path: folder,
        branch: 'terminal-work',
        main: false,
        detached: false,
        status: { oid: '', branch: 'terminal-work', changed: 1, untracked: 0, conflicted: 0 },
      },
    ],
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-terminal-preload-'));
  const preload = path.join(dir, 'terminal-preload.cjs');
  fs.writeFileSync(
    preload,
    `const {contextBridge,ipcRenderer}=require('electron');
const on=(channel)=>(callback)=>{const listener=(_e,value)=>callback(value);ipcRenderer.on(channel,listener);return()=>{ipcRenderer.removeListener(channel,listener)}};
contextBridge.exposeInMainWorld('terminalFixture',{
  folder:${JSON.stringify(folder)},
  repo:${JSON.stringify(repo)},
  openTerminal:(r,p,s)=>ipcRenderer.invoke('terminal-open',r,p,s),
  listTerminals:(r,p)=>ipcRenderer.invoke('terminal-list',r,p),
  attachTerminal:(r,p,id)=>ipcRenderer.invoke('terminal-attach',r,p,id),
  writeTerminal:(id,d)=>ipcRenderer.send('terminal-write',id,d),
  resizeTerminal:(id,c,r)=>ipcRenderer.send('terminal-resize',id,c,r),
  closeTerminal:(r,p,id)=>ipcRenderer.invoke('terminal-close',r,p,id),
  onTerminalActivity:on('terminal-activity'),
  onTerminalOutput:on('terminal-output'),
  onTerminalExit:on('terminal-exit'),
  changes:(r)=>ipcRenderer.invoke('fixture-local-changes',r),
  state:(r,p)=>ipcRenderer.invoke('fixture-local-state',r,p),
  bases:(r,p)=>ipcRenderer.invoke('fixture-local-bases',r,p),
  file:(r)=>ipcRenderer.invoke('fixture-local-file',r),
});`
  );
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 200) + ': ' + String(error));
    }) as Promise<T>;
  const drawerDump = `({drawer:!!document.querySelector('[data-terminal-drawer]'),panel:document.querySelector('.terminal-drawer-panel')?.textContent?.slice(0,300),
    tabs:[...document.querySelectorAll('[data-terminal-tab]')].map(t=>t.textContent),text:document.querySelector('[data-terminal-id]')?.gnosisTerminalText?.().slice(-1500),
    active:document.activeElement?.className,progress:document.querySelector('.local-workspace .changes-progress')?.textContent,
    notices:document.querySelector('.local-workspace-notices')?.textContent})`;
  const wait = (expression: string, label?: string) =>
    waitFor(win.webContents, expression, { label, dump: drawerDump, timeoutMs: 30_000 });
  const text = `(document.querySelector('[data-terminal-id]')?.gnosisTerminalText?.()??'')`;
  const toggle = () =>
    js(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'`',code:'Backquote',ctrlKey:true,bubbles:true,cancelable:true}))"
    );
  /**
   * A key pressed and released in the shell. The release matters: after a keydown xterm ignores typed input until the
   * key comes up, so without it the next command's text never reaches the shell.
   */
  const key = (init: string) =>
    js(
      `(()=>{const t=document.querySelector('.terminal-drawer .xterm-helper-textarea');for(const type of ['keydown','keyup'])t.dispatchEvent(new KeyboardEvent(type,{${init},bubbles:true,cancelable:true}))})()`
    );
  /** Types a command into the focused shell as the reader does: text through the input, then Enter as a key. */
  const run = async (command: string) => {
    await js("document.querySelector('.terminal-drawer .xterm-helper-textarea').focus()");
    await win.webContents.insertText(command);
    await key("key:'Enter',code:'Enter',keyCode:13");
  };
  // The folder as a shell may print it: as given, and as the system resolves it (Windows short names, /private/var).
  const folders = [...new Set([folder, fs.realpathSync.native(folder)])].map((value) =>
    windows ? value.toLowerCase() : value
  );
  /**
   * The open terminal's font as its renderer has it, beside a canvas measurement of `family` at its size: the cell
   * width must come from that font (WebGL rounds it up to whole device pixels), not from a fallback measured before
   * the font loaded.
   */
  const installFontState = () =>
    js(`window.terminalFontState=(family)=>{const el=document.querySelector('[data-terminal-id][data-attached]');const m=el?.gnosisTerminalFont?.();if(!m)return null;
      const c=document.createElement('canvas').getContext('2d');const width=(font)=>{c.font=font;return c.measureText('W').width};
      return {...m,renderer:el.dataset.terminalRenderer,expected:width(m.fontSize+"px '"+family+"'"),fallback:width(m.fontSize+'px monospace'),
        loaded:document.fonts.check(m.fontSize+"px '"+family+"'"),symbols:document.fonts.check(m.fontSize+"px 'Symbols Nerd Font Mono'",String.fromCodePoint(0xf07c))}};null`);
  const fontIs = (family: string, size: number) =>
    `(()=>{const s=window.terminalFontState(${JSON.stringify(family)});return !!s&&s.fontSize===${size}&&s.fontFamily.startsWith(${JSON.stringify(`'${family}', 'Symbols Nerd Font Mono'`)})&&s.loaded&&s.cellWidth>=s.expected-0.01&&s.cellWidth<s.expected+1/s.devicePixelRatio+0.01})()`;
  const fontDump = (family: string) => `JSON.stringify(window.terminalFontState(${JSON.stringify(family)}))`;
  const waitFont = async (family: string, size: number, label: string) => {
    try {
      await waitFor(win.webContents, fontIs(family, size), { label, timeoutMs: 30_000 });
    } catch (error) {
      throw new Error(`${String(error)}\nterminal font: ${await js<string>(fontDump(family))}`);
    }
  };
  const settingsClick = (label: string) =>
    js(
      `(()=>{const b=[...document.querySelectorAll('.settings-dialog button,.settings-dialog [role=tab]')].filter(b=>b.checkVisibility()).find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Missing '+${JSON.stringify(label)});b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  /** Types a value into a settings field and leaves it, as the reader does. */
  const setField = (id: string, value: string) =>
    js(
      `(()=>{const input=document.getElementById(${JSON.stringify(id)});input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));input.blur()})()`
    );
  const openTerminalSettings = async () => {
    await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:',',metaKey:true,ctrlKey:true,bubbles:true}))");
    await wait("[...document.querySelectorAll('.settings-dialog [role=tab]')].some(t=>t.textContent==='Integrations')");
    await settingsClick('Integrations');
    await wait("!!document.querySelector('[data-terminal-font-settings]')");
  };
  const closeSettings = async () => {
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await wait("!document.querySelector('.settings-dialog') && !!document.querySelector('[data-workspace-active=true] [data-terminal-id][data-attached]')");
    await waitSettled(win.webContents, 'terminal');
  };
  const shots = path.resolve('.impeccable/review/terminal');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?local-work`);
    await setViewport(win, 1440, 900);
    await waitForWorkbenchQueue(win.webContents);
    const row = `[data-local-worktree=${JSON.stringify(folder)}]`;
    await wait(`!!document.querySelector(${JSON.stringify(row)})`, 'the synthetic worktree in Local work');
    await js(`document.querySelector(${JSON.stringify(row)}).click()`);
    await wait(`document.querySelector('[data-local-workspace]')?.dataset.localWorkspace===${JSON.stringify(folder)}`);
    await wait(
      "document.querySelector('.local-workspace .changes-progress')?.textContent==='0 / 1 file viewed'",
      'Changes lists src/app.ts'
    );

    // Open in terminal: no app is saved in the fixture, so it asks which one, and launches nothing yet.
    await js(`document.querySelector('[aria-label="Worktree details and actions"]').dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}))`);
    await wait("!!document.querySelector('[data-open-terminal-app]')");
    await js("document.querySelector('[data-open-terminal-app]').click()");
    await wait('!!document.querySelector(\'.open-terminal-app-dialog [data-terminal-app="terminal"]\')');
    assert.equal(
      await js('JSON.stringify(window.fixtureTerminalAppCalls.at(-1))'),
      JSON.stringify({ repo: REPO, path: folder })
    );
    await js(
      "[...document.querySelectorAll('.open-terminal-app-dialog button')].find(b=>b.textContent==='Cancel').click()"
    );
    await wait("!document.querySelector('.open-terminal-app-dialog')");

    // ⌃` opens the drawer with one shell, and the shell has focus.
    await js("document.querySelector('.local-workspace h1').focus()");
    await toggle();
    await wait("!!document.querySelector('[data-terminal-id][data-attached]')", 'the first terminal to attach');
    await waitSettled(win.webContents, 'terminal');
    assert.deepEqual(await js("[...document.querySelectorAll('[data-terminal-tab]')].map(t=>t.textContent)"), [
      'Terminal 1',
    ]);
    await wait("document.activeElement?.classList.contains('xterm-helper-textarea')", 'the shell to take focus');

    // Docking changes the viewport, keeping the attached terminal and its shell.
    await wait(`!!document.querySelector('[aria-label="Dock terminal right"]')`);
    await js(`window.firstScreen=document.querySelector('[data-terminal-id]');document.querySelector('[aria-label="Dock terminal right"]').click()`);
    await wait(`!!document.querySelector('[data-terminal-drawer][data-right] [aria-label="Terminal width"]')`);
    await js(`document.querySelector('[aria-label="Dock terminal below"]').click()`);
    await wait(`!!document.querySelector('[data-terminal-drawer] [aria-label="Terminal height"]')`);
    assert.equal(await js("document.querySelector('[data-terminal-id][data-attached]')===window.firstScreen"), true);
    assert.equal(terminals.sessions.running(), 1);
    await waitSettled(win.webContents, 'terminal');
    await js("window.firstScreen.querySelector('.xterm-helper-textarea').focus()");

    // The terminal opened in the code font, loaded before xterm measured it: its cells are JetBrains Mono's width, and
    // the bundled symbols font is loaded for icons. The values go to the log, beside the fallback's width.
    await installFontState();
    await waitFont('JetBrains Mono', 13, 'the terminal measured in JetBrains Mono');
    assert.equal(await js("window.terminalFontState('JetBrains Mono').symbols"), true, 'Symbols Nerd Font Mono loaded');
    assert.equal(await js("window.terminalFontState('JetBrains Mono').lineHeight"), 1.2);
    console.log(`Terminal font on open: ${await js<string>(fontDump('JetBrains Mono'))}`);

    // echo prints, and the shell runs in the worktree.
    await run(windows ? 'Write-Output ("gnosis-" + 6*7)' : 'echo gnosis-$((6*7))');
    await wait(`${text}.includes('gnosis-42')`, 'echo output');
    await run(windows ? '(Get-Location).Path' : 'pwd');
    await wait(
      `${text}.split('\\n').some(line=>${JSON.stringify(folders)}.includes(${windows ? 'line.trim().toLowerCase()' : 'line.trim()'}))`,
      `the working folder: ${folders.join(' or ')}`
    );

    // Escape is the shell's: the worktree stays open, the drawer stays, and the shell still runs commands after it
    // (Control-C clears the line Escape started, as a reader would).
    await key("key:'Escape',code:'Escape',keyCode:27");
    await key("key:'c',code:'KeyC',keyCode:67,ctrlKey:true");
    await run(windows ? 'Write-Output ("esc-" + (40 + 2))' : 'echo esc-$((40 + 2))');
    await wait(`${text}.includes('esc-42')`, 'output after Escape');
    assert.equal(
      await js(
        '!!document.querySelector("[data-local-workspace]") && !!document.querySelector("[data-terminal-drawer]")'
      ),
      true
    );
    await capture('drawer');

    // Closed, the shell keeps running; opened again, its output is back, and focus went back to the page.
    await toggle();
    await wait("!document.querySelector('[data-terminal-drawer]')");
    assert.equal(
      await js("document.activeElement===document.querySelector('.local-workspace h1')"),
      true,
      'focus returns where it was'
    );
    assert.equal(terminals.sessions.running(), 1, 'closing the drawer stops nothing');
    await js("document.querySelector('[data-terminal-toggle]').click()");
    await wait("!!document.querySelector('[data-terminal-id][data-attached]')");
    await wait(`${text}.includes('gnosis-42')`, 'the buffered output after reopening');
    assert.deepEqual(
      await js("[...document.querySelectorAll('[data-terminal-tab]')].map(t=>t.textContent)"),
      ['Terminal 1'],
      'the same shell, not a new one'
    );

    // A command that writes a file: once the shell is quiet, Changes reads the worktree again by itself.
    await run(
      windows
        ? "Set-Content -Path src/added.ts -Value 'export const added = 1;'"
        : "printf 'export const added = 1;\\n' > src/added.ts"
    );
    try {
      await wait(
        "document.querySelector('.local-workspace .changes-progress')?.textContent==='0 / 2 files viewed'",
        'Changes to list src/added.ts'
      );
    } catch (error) {
      // What the worktree holds, beside what the page shows: was the file written, and did Changes miss it?
      const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd: folder,
        encoding: 'utf8',
      });
      throw new Error(`${String(error)}\ngit status in ${folder}:\n${status || '(clean)'}`);
    }
    assert.equal(await js("!!document.querySelector('.local-on-disk')"), false, 'refreshed, not offered');
    await capture('refreshed');

    // A second terminal is its own shell, in the same worktree.
    await js(
      "[...document.querySelectorAll('.terminal-drawer button')].find(b=>b.textContent.trim()==='New terminal').click()"
    );
    await wait(
      "[...document.querySelectorAll('[data-terminal-tab]')].map(t=>t.textContent).join()==='Terminal 1,Terminal 2'"
    );
    await wait("!!document.querySelector('[data-terminal-id][data-attached]')");
    assert.equal(terminals.sessions.running(), 2);

    // Settings suspends the terminal workspace. Verify each preference in the same shell after returning.
    await waitFont('JetBrains Mono', 13, 'the second terminal in JetBrains Mono');
    const cell = await js<number>("window.terminalFontState('JetBrains Mono').cellWidth");
    const shell = await js<string>("document.querySelector('[data-terminal-id][data-attached]').dataset.terminalId");
    await openTerminalSettings();
    await setField('terminal-font-size', '16');
    await closeSettings();
    await waitFont('JetBrains Mono', 16, 'the open terminal at 16 px');
    assert.ok((await js<number>("window.terminalFontState('JetBrains Mono').cellWidth")) > cell, 'wider cells');
    await openTerminalSettings();
    await setField('terminal-line-height', '1.5');
    await closeSettings();
    await wait("window.terminalFontState('JetBrains Mono')?.lineHeight===1.5", 'line height 1.5');
    // Iosevka ships with the app and is narrower (half an em), so its cells differ from JetBrains Mono's.
    await openTerminalSettings();
    await setField('terminal-font-family', 'Iosevka');
    await wait(
      "window.electronAPI.loadPreferences().then(p=>p.terminalFont?.family==='Iosevka'&&p.terminalFont.size===16&&p.terminalFont.lineHeight===1.5)",
      'the terminal font saved'
    );
    await capture('font-settings');
    await closeSettings();
    await waitFont('Iosevka', 16, 'the open terminal in Iosevka');
    assert.equal(await js("document.querySelector('[data-terminal-id][data-attached]').dataset.terminalId"), shell);

    // ⌘+ / ⌘0 (Control elsewhere) in the terminal change its size and save it.
    const mac = await js<boolean>(
      "(window.electronAPI?.platform||(/Macintosh/.test(navigator.userAgent)?'darwin':''))==='darwin'"
    );
    const zoomKey = (name: string, code: string) => `key:'${name}',code:'${code}',metaKey:${mac},ctrlKey:${!mac}`;
    await js("document.querySelector('.terminal-drawer .xterm-helper-textarea').focus()");
    await key(zoomKey('=', 'Equal'));
    await waitFont('Iosevka', 17, 'zoomed in to 17 px');
    await wait('window.electronAPI.loadPreferences().then(p=>p.terminalFont?.size===17)', 'the zoomed size saved');
    await key(zoomKey('0', 'Digit0'));
    await waitFont('Iosevka', 13, 'zoom reset to 13 px');

    // Back to "Same as code font": the terminal then follows a code font change too.
    await openTerminalSettings();
    await setField('terminal-font-family', '');
    await closeSettings();
    await waitFont('JetBrains Mono', 13, 'back to the code font');
    await js(
      "document.documentElement.style.setProperty('--font-mono',\"'Hack', 'JetBrains Mono', ui-monospace, monospace\")"
    );
    await waitFont('Hack', 13, 'the terminal in the new code font');
    console.log('Terminal browser checks passed.');
  } catch (error) {
    console.error(error);
    await capture('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    win.destroy();
    // The shells end before their folder goes: on Windows a shell's working folder cannot be removed while it runs.
    // dispose settles by its own deadline, force-killing what has not exited; the suite reports what that took.
    const { forced } = await terminals.dispose();
    if (forced.length) console.warn(`Teardown force-killed shells that did not exit: ${forced.join(', ')}.`);
    if (registry.size()) console.warn(`Teardown: ${registry.size()} tracked processes still running; ending them.`);
    registry.kill();
    // Best effort: on Windows a killed console host can hold the folder a moment longer than its shell. A delete that
    // still fails after its retries is logged and left to the system's temp cleanup; it never fails a passing suite.
    // (Thrown here, it was an unhandled rejection that ended the suite with exit code 1.)
    for (const folder of [root, dir])
      try {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch (error) {
        console.warn(`Left temp folder ${folder}: ${String(error)}`);
      }
    app.exit(process.exitCode ? 1 : 0);
  }
});

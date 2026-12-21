import { loadWorkbenchPage, waitFor, waitForWorkbenchQueue, screenshotsEnabled, captureStill, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { createChildProcessRegistry } from '../lib/child-processes';
import { createLocalWorkService } from '../src/local-work-service';
import { createLocalWorkChanges } from '../src/local-work-changes';
import { createPrWorktreeService } from '../src/pr-worktree-service';
import { createTerminalService } from '../src/terminal-service';
import { listedWorktree, type LocalWorkRefreshReason } from '../lib/local-work';
import { canonicalFolder, folderKey } from '../lib/canonical-path';
import { runLocalGit, type LocalGitRunner } from '../lib/local-work-git';
import { pathFileKinds } from '../lib/file-kinds';
import { terminalEnvironment } from '../lib/terminal-env';
import type { WorktreePhase } from '../lib/pr-worktree';
import type { LocalChangesRequest } from '../lib/local-work-base';
import type { PrFileRequest } from '../lib/pr-changes';

/**
 * Open in worktree (docs/local-work.md), with real Git and real shells: the app's Local work, Open in worktree and
 * terminal services run in this main process on a synthetic clone linked as klang/engine, whose `origin` names GitHub
 * and reaches a local bare repository through `insteadOf`. The fixture page shows its PR #151 (branch fix-1) and reaches
 * the services through a small preload, as the app's preload does. Covers:
 * - the steps show as main reports them, Cancel stops the fetch and names the step, and nothing is checked out;
 * - Open in worktree lands on the PR's Worktree tab, which shows only while a worktree is linked, and Local work lists it;
 * - the PR's Changes tab has no local scope switch; the header's Go to worktree opens the Worktree tab;
 * - the terminal drawer works in the Worktree tab;
 * - a new commit on the PR shows "PR has 1 new commit · Pull", and Pull fast-forwards;
 * - clicking the PR-linked worktree in Local work opens the PR on its Worktree tab;
 * - Remove refuses while the worktree has an untracked file, then removes it when clean and deletes its pushed branch.
 */
const REPO = 'klang/engine';
const BRANCH = 'fix-1';
const windows = process.platform === 'win32';
const identity = {
  GIT_AUTHOR_NAME: 'Gnosis Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Gnosis Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

function syntheticClone() {
  // Canonical, as the app lists folders: Windows' 8.3 names (RUNNER~1 in the default TEMP) resolved.
  const root = canonicalFolder(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-worktree-suite-')));
  const env = { ...process.env, ...identity };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const origin = path.join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = path.join(root, 'engine');
  git(root, 'clone', '-q', origin, clone);
  fs.mkdirSync(path.join(clone, 'src'));
  fs.writeFileSync(path.join(clone, 'src', 'snapshot.ts'), 'export const scratch = [];\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'Start');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
  git(clone, 'remote', 'set-head', 'origin', 'main');
  // The PR's branch, on the remote only.
  git(clone, 'checkout', '-q', '-b', BRANCH);
  fs.writeFileSync(path.join(clone, 'src', 'snapshot.ts'), 'export const scratch = new Array(64);\n');
  git(clone, 'commit', '-q', '-am', 'Reuse scratch buffers');
  git(clone, 'push', '-q', 'origin', BRANCH);
  git(clone, 'checkout', '-q', 'main');
  git(clone, 'branch', '-q', '-D', BRANCH);
  // The remote names GitHub, as a real clone's does; Git reaches the bare repository through insteadOf.
  git(clone, 'remote', 'set-url', 'origin', `https://github.com/${REPO}.git`);
  git(clone, 'config', `url.${origin}.insteadOf`, `https://github.com/${REPO}.git`);
  // Someone else who pushes to the PR later.
  const other = path.join(root, 'other');
  git(root, 'clone', '-q', '-b', BRANCH, origin, other);
  return { root, clone, other, git };
}

void app.whenReady().then(async () => {
  Object.assign(process.env, identity);
  const { root, clone, other, git } = syntheticClone();
  const folder = path.join(root, 'engine.worktrees', BRANCH);
  const entry = { repo: REPO, path: clone, remote: 'origin' };
  const windowRef: { win?: BrowserWindow } = {};
  const localWork = createLocalWorkService({
    clones: () => [entry],
    onChange: (snapshot) => {
      if (windowRef.win && !windowRef.win.isDestroyed()) windowRef.win.webContents.send('fixture-local-work-changed', snapshot);
    },
  });
  // As main's knownWorktree.
  const known = (repo: unknown, value: unknown) => listedWorktree(localWork.snapshot(), repo, value, (item) => canonicalFolder(item), (item) => folderKey(item));
  // A fetch the suite holds until it lets it go, as a slow network would: the dialog's steps and Cancel show meanwhile.
  const gate = { hold: true, waiting: [] as (() => void)[] };
  const releaseFetches = () => {
    gate.hold = false;
    for (const go of gate.waiting.splice(0)) go();
  };
  const gated: LocalGitRunner = (cwd, args, options) =>
    gate.hold && args.includes('fetch')
      ? new Promise((resolve, reject) => {
          if (options?.signal?.aborted) {
            reject(new Error('aborted'));
            return;
          }
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          gate.waiting.push(() => void runLocalGit(cwd, args, options).then(resolve, reject));
        })
      : runLocalGit(cwd, args, options);
  const registry = createChildProcessRegistry();
  // A plain shell, so the prompt is the same on every runner.
  const terminals = createTerminalService({
    script: path.join(__dirname, 'terminal-host.cjs'),
    ptyModule: path.resolve('node_modules/node-pty'),
    registry,
    worktree: known,
    shell: () => (windows ? { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile'] } : { file: '/bin/sh', args: [] }),
    env: () => ({ ...terminalEnvironment(process.env), PS1: '$ ' }),
  });
  terminals.register(ipcMain);
  const service = createPrWorktreeService({
    clones: () => [entry],
    snapshot: () => localWork.snapshot(),
    listed: known,
    refresh: () => localWork.refresh('clones'),
    closeTerminals: (value) => {
      const running = terminals.sessions.runningIn(value);
      terminals.sessions.closeFolder(value);
      return running;
    },
    git: gated,
  });
  const localChanges = createLocalWorkChanges({
    listed: (repo, value) => {
      try {
        known(repo, value);
        return true;
      } catch {
        return false;
      }
    },
  });
  const phases: WorktreePhase[] = [];
  ipcMain.handle('fixture-local-work', () => localWork.snapshot());
  ipcMain.handle('fixture-local-work-refresh', (_event, reason: LocalWorkRefreshReason) => {
    if (reason === 'manual') service.refreshed();
    return localWork.refresh(reason);
  });
  ipcMain.handle('fixture-worktree-open', (event, request: { pr?: unknown; remote?: unknown }) =>
    service.open(request, (phase) => {
      phases.push(phase);
      event.sender.send('fixture-worktree-progress', { phase });
    })
  );
  ipcMain.handle('fixture-worktree-cancel', () => service.cancelOpen());
  ipcMain.handle('fixture-worktree-removal', (_event, repo: unknown, value: unknown, head: unknown) => service.removalCheck(repo, value, head));
  ipcMain.handle('fixture-worktree-remove', (_event, repo: unknown, value: unknown, request: { force?: unknown; token?: unknown }) =>
    service.remove(repo, value, request)
  );
  ipcMain.handle('fixture-worktree-delete-branch', (_event, repo: unknown, branch: unknown, head: unknown) => service.deleteBranch(repo, branch, head));
  ipcMain.handle('fixture-worktree-sync', (_event, repo: unknown, value: unknown, pr: unknown, reason: unknown) =>
    service.sync(repo, value, pr, reason)
  );
  ipcMain.handle('fixture-worktree-pull', (_event, repo: unknown, value: unknown, pr: unknown, target: unknown) =>
    service.pull(repo, value, pr, target)
  );
  ipcMain.handle('fixture-worktree-setup', async (_event, repo: unknown) => ({ suggestion: await service.setupSuggestion(repo) }));
  ipcMain.handle('fixture-local-changes', async (_event, request: LocalChangesRequest) => {
    const changes = await localChanges.read({ ...request, path: known(request.repo, request.path) });
    return { ...changes, fileKinds: Object.fromEntries(changes.files.map((file) => [file.path, pathFileKinds(file.path)])) };
  });
  ipcMain.handle('fixture-local-state', async (_event, repo: string, value: string) => (await localChanges.fingerprint(known(repo, value))).state);
  ipcMain.handle('fixture-local-bases', (_event, repo: string, value: string) => localChanges.bases(known(repo, value)));
  ipcMain.handle('fixture-local-file', (_event, request: PrFileRequest) => localChanges.file({ ...request, afterOnly: false }));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-worktree-preload-'));
  const preload = path.join(dir, 'worktree-preload.cjs');
  fs.writeFileSync(
    preload,
    `const {contextBridge,ipcRenderer}=require('electron');
const on=(channel)=>(callback)=>{const listener=(_e,value)=>callback(value);ipcRenderer.on(channel,listener);return()=>{ipcRenderer.removeListener(channel,listener)}};
contextBridge.exposeInMainWorld('worktreeFixture',{
  root:${JSON.stringify(root)},
  getLocalWork:()=>ipcRenderer.invoke('fixture-local-work'),
  refreshLocalWork:(reason)=>ipcRenderer.invoke('fixture-local-work-refresh',reason),
  onLocalWorkChanged:on('fixture-local-work-changed'),
  openPrWorktree:(request)=>ipcRenderer.invoke('fixture-worktree-open',request),
  onWorktreeProgress:on('fixture-worktree-progress'),
  cancelPrWorktree:()=>ipcRenderer.invoke('fixture-worktree-cancel'),
  getWorktreeRemoval:(r,p,h)=>ipcRenderer.invoke('fixture-worktree-removal',r,p,h),
  removeWorktree:(r,p,q)=>ipcRenderer.invoke('fixture-worktree-remove',r,p,q),
  deleteWorktreeBranch:(r,b,h)=>ipcRenderer.invoke('fixture-worktree-delete-branch',r,b,h),
  getWorktreeSync:(r,p,pr,reason)=>ipcRenderer.invoke('fixture-worktree-sync',r,p,pr,reason),
  pullWorktree:(r,p,pr,t)=>ipcRenderer.invoke('fixture-worktree-pull',r,p,pr,t),
  getWorktreeSetup:(r)=>ipcRenderer.invoke('fixture-worktree-setup',r),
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
  const page = new BrowserWindow({
    width: 1400,
    height: 900,
    show: true,
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  windowRef.win = page;
  const js = <T = unknown>(code: string) =>
    page.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 200) + ': ' + String(error));
    }) as Promise<T>;
  const selectedTab = "document.querySelector('.pr-overview-tabs [aria-selected=true]')";
  const dump = `({scope:document.querySelector('.pr-local-scope')?.dataset.prLocalScope,worktree:document.querySelector('.pr-local-scope')?.dataset.prWorktree,
    tab:${selectedTab}?.textContent,action:document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction,
    dialog:document.querySelector('[data-pr-worktree-dialog],[data-worktree-remove]')?.textContent?.slice(0,400),
    steps:[...document.querySelectorAll('[data-pr-worktree-step]')].map(s=>s.dataset.prWorktreeStep+':'+s.dataset.state),
    sync:document.querySelector('[data-worktree-sync]')?.textContent,rows:[...document.querySelectorAll('[data-local-worktree]')].map(r=>r.dataset.localWorktree),
    drawer:document.querySelector('.terminal-drawer-panel')?.textContent?.slice(0,200),
    toasts:[...document.querySelectorAll('.app-toast')].map(t=>t.textContent?.slice(0,200)),heading:document.querySelector('.pr-overview-heading h1')?.textContent})`;
  const wait = (expression: string, label?: string) => waitFor(page.webContents, expression, { label, dump, timeoutMs: 30_000 });
  const row = (target: string) =>
    `[...document.querySelectorAll('[data-local-worktree]')].find(r=>r.dataset.localWorktree===${JSON.stringify(target)})`;
  const onWorktreeTab = `${selectedTab}?.hasAttribute('data-pr-worktree-tab') && document.querySelector('.pr-local-scope')?.dataset.prWorktree===${JSON.stringify(folder)}`;
  const openPr = () =>
    js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Reduce allocations')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  const toQueue = async () => {
    await js("document.querySelector('[data-slot=breadcrumb-list] button').click()");
    await wait(`!document.querySelector('.pr-overview-heading') && !!${row(clone)}`, 'the queue with Local work');
  };
  const shots = path.resolve('.impeccable/review/open-in-worktree');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(page);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(page)).toPNG());
  };
  const openRemoval = async () => {
    // The worktree row's menu (Shift+F10 opens it), then Remove worktree….
    await js(`${row(folder)}.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true}))`);
    await wait("[...document.querySelectorAll('[role=menuitem]')].some(i=>i.textContent.includes('Remove worktree'))", 'the worktree menu');
    await js("[...document.querySelectorAll('[role=menuitem]')].find(i=>i.textContent.includes('Remove worktree')).click()");
  };
  const terminalText = `(document.querySelector('.pr-worktree-tab [data-terminal-id]')?.gnosisTerminalText?.()??'')`;
  try {
    await loadWorkbenchPage(page, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?local-work&open-in-worktree`);
    await waitForWorkbenchQueue(page.webContents);
    await wait(`!!${row(clone)}`, 'the synthetic clone in Local work');

    // PR #151: no worktree has its branch, so the header offers Open in worktree, and there is no Worktree tab.
    await openPr();
    await wait("document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction==='open'", 'Open in worktree in the header');
    assert.equal(await js("!!document.querySelector('[data-pr-worktree-tab]')"), false, 'no Worktree tab before one is linked');

    // The steps show as main reports them. Cancel stops the fetch, the step says so, and nothing is checked out.
    await js("document.querySelector('[data-pr-worktree-action]').click()");
    await wait("document.querySelector('[data-pr-worktree-step=fetching]')?.dataset.state==='current' && !!document.querySelector('[data-pr-worktree-cancel]')", 'the fetch step');
    await capture('fetching');
    await js("document.querySelector('[data-pr-worktree-cancel]').click()");
    await wait("document.querySelector('[data-pr-worktree-dialog]')?.dataset.prWorktreeDialog==='failed' && document.querySelector('[data-pr-worktree-step=fetching]')?.dataset.state==='failed'", 'the cancelled step');
    assert.equal(fs.existsSync(folder), false, 'nothing was checked out');
    await js("[...document.querySelectorAll('[data-pr-worktree-dialog] button')].find(b=>b.textContent==='Close').click()");
    await wait("!document.querySelector('[data-pr-worktree-dialog]')");

    // Again, and the fetch goes through: it lands on the PR's Worktree tab, and Local work lists the worktree.
    await js("document.querySelector('[data-pr-worktree-action]').click()");
    await wait("document.querySelector('[data-pr-worktree-step=fetching]')?.dataset.state==='current'", 'the fetch step again');
    releaseFetches();
    await wait(onWorktreeTab, 'the Worktree tab');
    assert.deepEqual(phases, ['fetching', 'fetching', 'creating'], 'main reported each step as it started');
    await wait("[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes('Worktree ready'))", 'the notice');
    assert.ok(
      await js(`window.electronAPI.getLocalWork().then(s=>s.repos.some(r=>r.worktrees.some(w=>w.path===${JSON.stringify(folder)})))`),
      'Local work lists the new worktree'
    );
    assert.equal(git(folder, 'rev-parse', '--abbrev-ref', '@{upstream}'), `origin/${BRANCH}`, 'the branch tracks the PR’s branch');
    assert.equal(git(clone, 'config', '--get', `branch.${BRANCH}.gnosis-pr`), 'https://github.com/klang/engine/pull/151');
    await wait("document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction==='go'", 'Go to worktree');
    await capture('worktree-tab');

    // The terminal drawer works in the tab: a shell in the worktree.
    await js("document.querySelector('.pr-worktree-tab [data-terminal-toggle]').click()");
    await wait("!!document.querySelector('.pr-worktree-tab [data-terminal-id][data-attached]')", 'a shell in the Worktree tab');
    await js("document.querySelector('.pr-worktree-tab .xterm-helper-textarea').focus()");
    await page.webContents.insertText(windows ? 'Write-Output ("tab-" + 6*7)' : 'echo tab-$((6*7))');
    await js("(()=>{const t=document.querySelector('.pr-worktree-tab .xterm-helper-textarea');for(const type of ['keydown','keyup'])t.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}))})()");
    await wait(`${terminalText}.includes('tab-42')`, 'the shell’s output');
    assert.equal(terminals.sessions.runningIn(folder), 1);
    // The shell ends here, so its working folder is free before the removal below (Windows holds a running shell's).
    await js("document.querySelector('.pr-worktree-tab .xterm-helper-textarea').focus()");
    await page.webContents.insertText('exit');
    await js("(()=>{const t=document.querySelector('.pr-worktree-tab .xterm-helper-textarea');for(const type of ['keydown','keyup'])t.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}))})()");
    await wait("!!document.querySelector('.pr-worktree-tab .terminal-drawer-exited')", 'the shell to exit');

    // The PR's Changes tab is the PR as GitHub has it: no local scopes there. Go to worktree comes back to the tab.
    await js(`(()=>{const b=[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].find(b=>b.getBoundingClientRect().width&&b.querySelector('.pr-tab-label')?.dataset.label==='Changes');if(!b)throw Error('Missing tab Changes');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`);
    await wait(`${selectedTab}?.textContent.includes('Changes')`);
    assert.equal(await js("!!document.querySelector('[data-pr-scope]') || [...document.querySelectorAll('[data-local-scope]')].some(b=>b.checkVisibility())"), false, 'no scope switch in Changes');
    await js("document.querySelector('[data-pr-worktree-action]').click()");
    await wait(onWorktreeTab, 'Go to worktree opens the Worktree tab');
    assert.equal(fs.readdirSync(path.join(root, 'engine.worktrees')).length, 1, 'no second worktree');

    // Someone pushes to the PR. After Refresh in Local work, the PR link offers Pull, which fast-forwards.
    fs.writeFileSync(path.join(other, 'src', 'snapshot.ts'), 'export const scratch = new Array(128);\n');
    git(other, 'commit', '-q', '-am', 'Grow scratch buffers');
    git(other, 'push', '-q', 'origin', BRANCH);
    await js("window.electronAPI.refreshLocalWork('manual')");
    await wait("document.querySelector('[data-worktree-sync]')?.dataset.worktreeSync==='behind'", 'PR has new commits');
    assert.match(await js<string>("document.querySelector('[data-worktree-sync]').textContent"), /PR has 1 new commit/);
    await wait("!!document.querySelector('[data-worktree-pull]:not(:disabled)')", 'Pull enabled');
    await capture('behind');
    await js("document.querySelector('[data-worktree-pull]').click()");
    await wait("!document.querySelector('[data-worktree-sync]')", 'up to date after Pull');
    assert.equal(fs.readFileSync(path.join(folder, 'src', 'snapshot.ts'), 'utf8'), 'export const scratch = new Array(128);\n');

    // In Local work, the PR-linked worktree opens its PR on the Worktree tab.
    await toQueue();
    await js(`${row(folder)}.click()`);
    await wait(onWorktreeTab, 'the PR’s Worktree tab from Local work');
    await toQueue();

    // An untracked file: Remove refuses, lists it, and keeps the folder.
    fs.writeFileSync(path.join(folder, 'notes.md'), 'mine\n');
    await openRemoval();
    await wait("document.querySelector('[data-worktree-remove]')?.dataset.worktreeRemove==='blocked'", 'removal refused');
    assert.match(await js<string>("document.querySelector('[data-worktree-removal-losses]').textContent"), /notes\.md/);
    await capture('remove-blocked');
    await js("[...document.querySelectorAll('[data-worktree-remove] button')].find(b=>b.textContent==='Keep worktree').click()");
    await wait("!document.querySelector('[data-worktree-remove]')");
    assert.ok(fs.existsSync(path.join(folder, 'notes.md')), 'nothing was removed');

    // Clean again: it removes (the shell closes first), then deletes the branch, whose commits are all on the remote.
    fs.rmSync(path.join(folder, 'notes.md'));
    await openRemoval();
    await wait("document.querySelector('[data-worktree-remove]')?.dataset.worktreeRemove==='confirm'", 'the clean confirmation');
    await js("document.querySelector('[data-worktree-remove-confirm]').click()");
    await wait("document.querySelector('[data-worktree-remove]')?.dataset.worktreeRemove==='branch'", 'the branch offer');
    assert.equal(fs.existsSync(folder), false, 'the worktree folder is gone');
    assert.equal(terminals.sessions.runningIn(folder), 0, 'its shell closed');
    await js("document.querySelector('[data-worktree-delete-branch]').click()");
    await wait("!document.querySelector('[data-worktree-remove]')");
    assert.equal(git(clone, 'branch', '--list', BRANCH), '', 'the pushed branch was deleted');
    await wait(`!${row(folder)}`, 'Local work no longer lists it');
    await openPr();
    await wait("document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction==='open' && !document.querySelector('[data-pr-worktree-tab]')", 'the PR without a worktree or its tab');
    console.log('Open in worktree browser checks passed.');
  } catch (error) {
    console.error(error);
    await capture('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    page.destroy();
    localWork.dispose();
    // The shells end before their folder goes: on Windows a shell's working folder cannot be removed while it runs.
    const { forced } = await terminals.dispose();
    if (forced.length) console.warn(`Teardown force-killed shells that did not exit: ${forced.join(', ')}.`);
    registry.kill();
    for (const target of [root, dir])
      try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch (error) {
        console.warn(`Left temp folder ${target}: ${String(error)}`);
      }
    app.exit(process.exitCode ? 1 : 0);
  }
});

import { loadWorkbenchPage, waitFor, waitForWorkbenchQueue, screenshotsEnabled, captureStill, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { createLocalWorkService } from '../src/local-work-service';
import { createLocalWorkChanges } from '../src/local-work-changes';
import { createPrWorktreeService } from '../src/pr-worktree-service';
import { listedWorktree, type LocalWorkRefreshReason } from '../lib/local-work';
import { pathFileKinds } from '../lib/file-kinds';
import type { LocalChangesRequest } from '../lib/local-work-base';
import type { PrFileRequest } from '../lib/pr-changes';

/**
 * Open in worktree (docs/local-work.md), with real Git: the app's Local work and Open in worktree services run in this
 * main process on a synthetic clone linked as klang/engine, whose `origin` names GitHub and reaches a local bare
 * repository through `insteadOf`. The fixture page shows its PR #151 (branch fix-1) and reaches the services through a
 * small preload, as the app's preload does. Covers: Open in worktree creates the worktree, the PR's Changes switch to
 * Local branch and Local work lists it; the header then says Go to worktree; a new commit on the PR shows "PR has 1 new
 * commit · Pull", and Pull fast-forwards; Remove refuses while the worktree has an untracked file, then removes it when
 * clean, and deletes its pushed branch.
 */
const REPO = 'klang/engine';
const BRANCH = 'fix-1';
const identity = {
  GIT_AUTHOR_NAME: 'Gnosis Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Gnosis Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

function syntheticClone() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gnosis-worktree-suite-')));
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
  const windows: { win?: BrowserWindow } = {};
  const localWork = createLocalWorkService({
    clones: () => [entry],
    onChange: (snapshot) => {
      if (windows.win && !windows.win.isDestroyed()) windows.win.webContents.send('fixture-local-work-changed', snapshot);
    },
  });
  const known = (repo: unknown, value: unknown) => listedWorktree(localWork.snapshot(), repo, value, (item) => path.resolve(item));
  const service = createPrWorktreeService({
    clones: () => [entry],
    snapshot: () => localWork.snapshot(),
    listed: known,
    refresh: () => localWork.refresh('clones'),
    closeTerminals: () => 0,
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
  ipcMain.handle('fixture-local-work', () => localWork.snapshot());
  ipcMain.handle('fixture-local-work-refresh', (_event, reason: LocalWorkRefreshReason) => {
    if (reason === 'manual') service.refreshed();
    return localWork.refresh(reason);
  });
  ipcMain.handle('fixture-worktree-open', (_event, request: { pr?: unknown; remote?: unknown }) => service.open(request));
  ipcMain.handle('fixture-worktree-removal', (_event, repo: unknown, value: unknown) => service.removalCheck(repo, value));
  ipcMain.handle('fixture-worktree-remove', (_event, repo: unknown, value: unknown, request: { force?: unknown; token?: unknown }) =>
    service.remove(repo, value, request)
  );
  ipcMain.handle('fixture-worktree-delete-branch', (_event, repo: unknown, branch: unknown) => service.deleteBranch(repo, branch));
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
contextBridge.exposeInMainWorld('worktreeFixture',{
  root:${JSON.stringify(root)},
  getLocalWork:()=>ipcRenderer.invoke('fixture-local-work'),
  refreshLocalWork:(reason)=>ipcRenderer.invoke('fixture-local-work-refresh',reason),
  onLocalWorkChanged:(callback)=>{const listener=(_e,value)=>callback(value);ipcRenderer.on('fixture-local-work-changed',listener);return()=>{ipcRenderer.removeListener('fixture-local-work-changed',listener)}},
  openPrWorktree:(request)=>ipcRenderer.invoke('fixture-worktree-open',request),
  getWorktreeRemoval:(r,p)=>ipcRenderer.invoke('fixture-worktree-removal',r,p),
  removeWorktree:(r,p,q)=>ipcRenderer.invoke('fixture-worktree-remove',r,p,q),
  deleteWorktreeBranch:(r,b)=>ipcRenderer.invoke('fixture-worktree-delete-branch',r,b),
  getWorktreeSync:(r,p,pr,reason)=>ipcRenderer.invoke('fixture-worktree-sync',r,p,pr,reason),
  pullWorktree:(r,p,pr,t)=>ipcRenderer.invoke('fixture-worktree-pull',r,p,pr,t),
  getWorktreeSetup:(r)=>ipcRenderer.invoke('fixture-worktree-setup',r),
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
  windows.win = page;
  const js = <T = unknown>(code: string) =>
    page.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(code.slice(0, 200) + ': ' + String(error));
    }) as Promise<T>;
  const dump = `({scope:document.querySelector('.pr-local-scope')?.dataset.prLocalScope,worktree:document.querySelector('.pr-local-scope')?.dataset.prWorktree,
    action:document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction,dialog:document.querySelector('[data-pr-worktree-dialog],[data-worktree-remove]')?.textContent?.slice(0,400),
    sync:document.querySelector('[data-worktree-sync]')?.textContent,rows:[...document.querySelectorAll('[data-local-worktree]')].map(r=>r.dataset.localWorktree),
    scopes:[...document.querySelectorAll('[data-pr-scope]')].map(b=>b.dataset.prScope+':'+b.checkVisibility()+':'+b.getBoundingClientRect().width),toasts:[...document.querySelectorAll('.app-toast')].map(t=>t.textContent?.slice(0,200)),heading:document.querySelector('.pr-overview-heading h1')?.textContent})`;
  const wait = (expression: string, label?: string) => waitFor(page.webContents, expression, { label, dump, timeoutMs: 30_000 });
  const row = (target: string) =>
    `[...document.querySelectorAll('[data-local-worktree]')].find(r=>r.dataset.localWorktree===${JSON.stringify(target)})`;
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
  try {
    await loadWorkbenchPage(page, `${process.env.GNOSIS_WORKBENCH_URL ?? ''}?local-work&open-in-worktree`);
    await waitForWorkbenchQueue(page.webContents);
    await wait(`!!${row(clone)}`, 'the synthetic clone in Local work');

    // Open PR #151: no worktree has its branch, so the header offers Open in worktree.
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Reduce allocations')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await wait("document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction==='open'", 'Open in worktree in the header');
    await js("document.querySelector('[data-pr-worktree-action]').click()");

    // It creates the worktree beside the clone, Local work lists it, and Changes switch to Local branch.
    await wait(`document.querySelector('.pr-local-scope')?.dataset.prLocalScope==='branch' && document.querySelector('.pr-local-scope')?.dataset.prWorktree===${JSON.stringify(folder)}`, 'the Local branch scope');
    await wait("[...document.querySelectorAll('.app-toast')].some(t=>t.textContent.includes('Worktree ready'))", 'the notice');
    assert.ok(
      await js("[...document.querySelectorAll('.app-toast button')].some(b=>b.textContent==='Open terminal drawer')"),
      'the notice offers the terminal drawer'
    );
    assert.ok(
      await js(`window.electronAPI.getLocalWork().then(s=>s.repos.some(r=>r.worktrees.some(w=>w.path===${JSON.stringify(folder)})))`),
      'Local work lists the new worktree'
    );
    assert.equal(git(folder, 'rev-parse', '--abbrev-ref', '@{upstream}'), `origin/${BRANCH}`, 'the branch tracks the PR’s branch');
    assert.equal(git(clone, 'config', '--get', `branch.${BRANCH}.gnosis-pr`), 'https://github.com/klang/engine/pull/151');
    await capture('created');

    // Linked now: the header goes to the worktree.
    await wait("document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction==='go'", 'Go to worktree');
    await wait("Array.from(document.querySelectorAll('[data-pr-scope=pr]')).some(b=>b.checkVisibility())", 'the PR scope button');
    await js("Array.from(document.querySelectorAll('[data-pr-scope=pr]')).find(b=>b.checkVisibility()).click()");
    await wait("!document.querySelector('.pr-local-scope')");
    await js("document.querySelector('[data-pr-worktree-action]').click()");
    await wait("document.querySelector('.pr-local-scope')?.dataset.prLocalScope==='branch'", 'Go to worktree opens Local branch');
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

    // Back to the queue, where Local work lists the worktree in the sidebar.
    await js("document.querySelector('[data-slot=breadcrumb-list] button').click()");
    await wait(`!document.querySelector('.pr-local-scope') && !!${row(folder)}`, 'the worktree row in Local work');

    // An untracked file: Remove refuses, lists it, and keeps the folder.
    fs.writeFileSync(path.join(folder, 'notes.md'), 'mine\n');
    await openRemoval();
    await wait("document.querySelector('[data-worktree-remove]')?.dataset.worktreeRemove==='blocked'", 'removal refused');
    assert.match(await js<string>("document.querySelector('[data-worktree-removal-losses]').textContent"), /notes\.md/);
    await capture('remove-blocked');
    await js("[...document.querySelectorAll('[data-worktree-remove] button')].find(b=>b.textContent==='Keep worktree').click()");
    await wait("!document.querySelector('[data-worktree-remove]')");
    assert.ok(fs.existsSync(path.join(folder, 'notes.md')), 'nothing was removed');

    // Clean again: it removes, then deletes the branch, whose commits are all on the remote.
    fs.rmSync(path.join(folder, 'notes.md'));
    await openRemoval();
    await wait("document.querySelector('[data-worktree-remove]')?.dataset.worktreeRemove==='confirm'", 'the clean confirmation');
    await js("document.querySelector('[data-worktree-remove-confirm]').click()");
    await wait("document.querySelector('[data-worktree-remove]')?.dataset.worktreeRemove==='branch'", 'the branch offer');
    assert.equal(fs.existsSync(folder), false, 'the worktree folder is gone');
    await js("document.querySelector('[data-worktree-delete-branch]').click()");
    await wait("!document.querySelector('[data-worktree-remove]')");
    assert.equal(git(clone, 'branch', '--list', BRANCH), '', 'the pushed branch was deleted');
    await wait(`!${row(folder)}`, 'Local work no longer lists it');
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Reduce allocations')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
    await wait("document.querySelector('[data-pr-worktree-action]')?.dataset.prWorktreeAction==='open' && !document.querySelector('.pr-local-scope')", 'the PR without a worktree');
    console.log('Open in worktree browser checks passed.');
  } catch (error) {
    console.error(error);
    await capture('failure').catch(() => {});
    process.exitCode = 1;
  } finally {
    page.destroy();
    localWork.dispose();
    for (const target of [root, dir])
      try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch (error) {
        console.warn(`Left temp folder ${target}: ${String(error)}`);
      }
    app.exit(process.exitCode ? 1 : 0);
  }
});

import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { captureStill, loadWorkbenchPage, waitFor, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import { chooseWorkspaceMenuItem } from './workspace-menu';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    useContentSize: true,
    show: true,
    webPreferences: { backgroundThrottling: false },
  });
  const js = <T = unknown>(source: string) => win.webContents.executeJavaScript(source) as Promise<T>;
  const wait = (source: string) => waitFor(win.webContents, source);
  const capture = async (name: string) => {
    // Theme, zoom, and finite dialog transitions finish first; the loading spinners loop forever and do not count.
    if (!screenshotsEnabled()) return settleStill(win);
    const image = await captureStill(win);
    const dir = path.resolve('.impeccable/review/loading-states');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
  };
  try {
    const base = process.env.GNOSIS_WORKBENCH_URL ?? '';
    // Exercise an actual delayed Settings read, including closing it while it is pending.
    await loadWorkbenchPage(win, base);
    await waitForWorkbenchQueue(win.webContents);
    await js(
      `(()=>{const read=window.electronAPI.loadPreferences;window.electronAPI.loadPreferences=()=>new Promise(resolve=>{window.releaseSettings=()=>read().then(resolve)})})()`
    );
    // Use the regular Settings entry point.
    await js(chooseWorkspaceMenuItem('[aria-label="Settings"]'));
    await wait(`!!document.querySelector('[data-workspace-active=true] .settings-workbench .loading-state') && typeof window.releaseSettings==='function'`);
    await capture('settings-light');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await js(`window.releaseSettings()`);
    await wait(`!document.querySelector('.settings-workbench') && !!document.querySelector('[data-workspace-active=true] .queue-list')`);
    await loadWorkbenchPage(win, new URL('/tests/fixtures/loading-states.html', base).href);
    // macOS and Windows CI desktops prefer reduced motion, which removes the animation. Test each preference
    // explicitly instead of inheriting the host's.
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    await wait(`document.querySelector('.loading-signal')?.getAnimations().length === 1`);
    await wait(`document.querySelector('#offscreen [data-loading-visible]')?.dataset.loadingVisible==='false'`);
    assert.equal(
      await js(`getComputedStyle(document.querySelector('#offscreen .loading-signal')).animationPlayState`),
      'paused'
    );
    assert.equal(
      await js(`document.querySelectorAll('[role=progressbar]').length`),
      0,
      'No simulated completion percentage'
    );
    await capture('laptop-light');
    await js(`document.documentElement.classList.add('dark')`);
    await capture('laptop-dark');
    win.setContentSize(760, 640);
    await wait('innerWidth === 760');
    await capture('compact-dark');
    win.webContents.setZoomFactor(2);
    await wait(`innerWidth <= 380 && document.documentElement.scrollWidth <= innerWidth`);
    await capture('zoom-dark');
    win.webContents.setZoomFactor(1);
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    assert.ok(
      await js(
        `Array.from(document.querySelectorAll('.loading-signal,.loading-spinner')).every(el=>getComputedStyle(el).animationName==='none')`
      )
    );
    // Task Rows keep their running mark as a still half-filled circle.
    assert.ok(await js(`!!document.querySelector('.task-glyph[data-status=running]')`));
    assert.ok(
      await js(
        `Array.from(document.querySelectorAll('.task-glyph')).every(el=>getComputedStyle(el).animationName==='none')`
      ),
      'Reduced motion stops the running mark'
    );
    assert.equal(await js(`document.querySelector('.explanation-build [role=status]').textContent`), 'Writing topics');
    assert.ok(await js(`document.querySelector('[role=status]').textContent.includes('Loading changed files')`));
    await js(`document.querySelector('button').click()`);
    await wait(`document.body.innerText.includes('Changes are ready.')`);
    assert.equal(await js(`document.querySelectorAll('.workflow-graph-state .loading-state').length`), 0);
    win.webContents.debugger.detach();
    console.log(
      'Loading state browser checks passed: delayed settings and dismissal, shared motion, offscreen pause, light/dark, compact/zoom, reduced motion, and completion.'
    );
    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    await capture('failure').catch(() => {});
    win.destroy();
    app.exit(1);
  }
});

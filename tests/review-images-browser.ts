import { clickControl } from './workbench-controls';
import { captureStill, loadWorkbenchPage, waitFor, waitForStill, waitForValue, waitForWorkbenchQueue, screenshotsEnabled } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: true,
    width: 1280,
    height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((error: unknown) => {
      throw new Error(`${code}: ${String(error)}`);
    }) as Promise<T>;
  const wait = (expression: string) => waitFor(win.webContents, expression);
  const expectValue = (expression: string, expected: unknown) => waitForValue(win.webContents, expression, expected);
  /** After setSize, waits until the page lays out at the window's new content width and has stopped moving. */
  const resized = async () => {
    await wait(`innerWidth===${win.getContentSize()[0]}`);
    await waitForStill(win.webContents);
  };
  const click = (label: string) =>
    js(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);
  try {
    const url = process.env.GNOSIS_WORKBENCH_URL;
    if (!url) throw new Error('Missing fixture URL');
    await loadWorkbenchPage(win, url + '?images');
    await waitForWorkbenchQueue(win.webContents);
    await js(
      "[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Introduce a bounded')).click()"
    );
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await wait(
      "document.querySelectorAll('.review-image-stage img').length===7 && [...document.querySelectorAll('.review-image-stage img')].every(i=>i.naturalWidth>0)"
    );
    assert.equal(await js('window.imageScriptRan'), undefined);
    assert.equal(await js("document.querySelectorAll('.review-image-pair[data-single=true]').length"), 2);
    assert.equal(await js("document.querySelector('.review-image-source').open"), false);
    await js("document.querySelector('.review-image-source summary').click()");
    await wait(
      "document.querySelector('.review-image-source').open && !!document.querySelector('.review-image-source diffs-container')"
    );
    await js("document.querySelector('.review-image-source summary').click()");
    await js("document.querySelector('.review-image-retry').click()");
    await wait(
      "document.querySelectorAll('.review-image-stage img').length===8 && !document.querySelector('.review-image-retry')"
    );
    await js("document.querySelector('.review-file-viewed input').click()");
    await expectValue("document.querySelector('.review-file-content').hidden", true);
    await js("document.querySelector('.review-file-expand').click()");
    await wait("!document.querySelector('.review-file-content').hidden");
    await js(
      "document.querySelector('.review-image-stage').focus();document.querySelector('.review-image-stage').click()"
    );
    await wait("!!document.querySelector('[role=dialog]')");
    await click('Actual size');
    await expectValue("document.querySelector('.review-image-full').dataset.actualSize", 'true');
    await js("document.querySelector('[data-slot=dialog-close]').click()");
    await wait("!document.querySelector('[role=dialog]')");
    await expectValue("document.activeElement.classList.contains('review-image-stage')", true);
    await js("document.querySelector('.review-file-viewed input').click()");
    const geometry = `(() => {const [a,b]=document.querySelectorAll('.review-image-stage');const x=a.getBoundingClientRect(),y=b.getBoundingClientRect(); return {aligned:Math.abs(x.top-y.top)<1, separated:x.right<y.left, width:x.width, overflow:document.documentElement.scrollWidth>innerWidth};})()`;
    for (const width of [1280, 900]) {
      win.setSize(width, 800);
      await resized();
      const g = await js<{ aligned: boolean; separated: boolean; width: number; overflow: boolean }>(geometry);
      assert.ok(g.aligned && g.separated && g.width > 80 && !g.overflow, JSON.stringify(g));
    }
    win.setSize(1280, 800);
    await resized();
    await wait("document.querySelectorAll('.review-image-stage img').length>=7");
    await js("document.querySelector('.review-image-diff').scrollIntoView({block:'start'})");
    if (screenshotsEnabled()) fs.writeFileSync(path.join(os.tmpdir(), 'gnosis-images-light.png'), (await captureStill(win)).toPNG());
    await js("document.documentElement.classList.add('dark')");
    if (screenshotsEnabled()) fs.writeFileSync(path.join(os.tmpdir(), 'gnosis-images-dark.png'), (await captureStill(win)).toPNG());
    console.log(
      'Image comparison browser checks passed: raster/SVG, two columns, added/deleted, source, safe SVG, retry, Viewed, zoom and focus.'
    );
    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    fs.writeFileSync(
      path.join(os.tmpdir(), 'gnosis-images-failure.png'),
      (await win.webContents.capturePage()).toPNG()
    );
    win.destroy();
    app.exit(1);
  }
});

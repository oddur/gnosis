import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { buildExplainerDocument } from '../lib/explainer-document';
import { validateExplainerInBrowser, protectExplainerFrames } from '../src/explainer-validation';
import { explainer } from './fixtures/explainer';
import { testExplainerMotion } from './explainer-motion-browser';

app.on('window-all-closed', () => {});
void app.whenReady().then(async () => {
  try {
    console.log('browser: validation');
    await validateExplainerInBrowser(explainer);
    await assert.rejects(validateExplainerInBrowser({ ...explainer, javascript: 'not valid javascript !!!' }));
    await assert.rejects(
      validateExplainerInBrowser({ ...explainer, javascript: 'window.explainer = {};' }),
      /reset, step/
    );
    await assert.rejects(
      validateExplainerInBrowser({ ...explainer, javascript: 'while (true) {}' }),
      /within 10 seconds/
    );
    await assert.rejects(
      validateExplainerInBrowser({
        ...explainer,
        javascript:
          explainer.javascript +
          '\ncount.addEventListener("input", () => { if (count.value === "5") throw new Error("maximum input failed"); });',
      }),
      /maximum input failed/
    );
    await validateExplainerInBrowser({
      ...explainer,
      javascript:
        explainer.javascript +
        `
if (typeof window.electronAPI !== 'undefined' || typeof require !== 'undefined') throw new Error('Host API leaked');
let accessed = false; try { accessed = !!parent.document.body; } catch {}
if (accessed) throw new Error('Parent DOM leaked');`,
    });

    // Exercise the production iframe policy without the validator's extra
    // session-wide network block: fetches, images and navigation must fail.
    console.log('browser: isolation');
    let requests = 0;
    const server = createServer((_req, res) => {
      requests++;
      res.end('unexpected');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}/leak`;
    const preload = path.join(__dirname, 'probe-preload.cjs');
    fs.writeFileSync(
      preload,
      "require('electron').contextBridge.exposeInMainWorld('electronAPI', {hostMarker: true});"
    );
    const window = new BrowserWindow({
      show: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    protectExplainerFrames(window);
    // Each way out the frame tries is seen and refused here, so the check waits for the attempts, not for time.
    const attempts = { open: 0, navigate: 0 };
    window.webContents.setWindowOpenHandler(() => {
      attempts.open++;
      return { action: 'deny' };
    });
    window.webContents.on('will-frame-navigate', (event) => {
      if (event.url === url) attempts.navigate++;
    });
    try {
      await window.loadURL('data:text/html,<html><body></body></html>');
      assert.equal(await window.webContents.executeJavaScript('window.electronAPI.hostMarker'), true);
      const html = buildExplainerDocument(
        {
          ...explainer,
          html:
            explainer.html +
            '<iframe src="' +
            url +
            '"></iframe><meta http-equiv="refresh" content="0;url=' +
            url +
            '">',
          javascript:
            explainer.javascript +
            `
if (typeof window.electronAPI !== 'undefined') throw new Error('App preload leaked into the generated frame');
const probe = (kind, outcome) => parent.postMessage({ probe: kind, outcome }, '*');
fetch(${JSON.stringify(url)}).then(() => probe('fetch', 'loaded'), () => probe('fetch', 'blocked'));
const image = new Image(); image.onload = () => probe('image', 'loaded'); image.onerror = () => probe('image', 'blocked'); image.src = ${JSON.stringify(url)};
window.open(${JSON.stringify(url)});
setTimeout(() => { location.href = ${JSON.stringify(url)}; }, 20);`,
        },
        'sandbox-test'
      );
      // A hang backstop: the frame says it is ready within a second or two.
      const ready: unknown = await window.webContents.executeJavaScript(`new Promise(resolve => {
        const frame = document.createElement('iframe'); frame.sandbox = 'allow-scripts';
        window.probes = {};
        addEventListener('message', e => {
          if (e.source !== frame.contentWindow) return;
          if (e.data?.event === 'ready') resolve(true);
          if (e.data?.probe) window.probes[e.data.probe] = e.data.outcome;
        });
        frame.srcdoc = ${JSON.stringify(html)}; document.body.append(frame);
        setTimeout(() => resolve(false), 30000);
      })`);
      assert.equal(ready, true);
      // Every attempt has an answer: the reads failed and the delayed navigation was seen (and refused). The sandbox
      // blocks the popup in the renderer, so it may never reach the open handler; it would have been denied there too.
      const answered = async () => {
        const probes = (await window.webContents.executeJavaScript('window.probes')) as Record<string, string>;
        return { probes, ...attempts, done: !!probes.fetch && !!probes.image && attempts.navigate > 0 };
      };
      for (let i = 0; !(await answered()).done; i++) {
        if (i >= 300)
          throw new Error(`The sandbox's attempts were not all answered: ${JSON.stringify(await answered())}`);
        // timing-ok: poll
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.deepEqual((await answered()).probes, { fetch: 'blocked', image: 'blocked' });
      assert.equal(requests, 0, 'the sandbox cannot send data or navigate to a network endpoint');
    } finally {
      window.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // Tall saved diagrams fit beside their controls without scaling up text.
    console.log('browser: layout');
    const layoutWindow = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    try {
      const tall = {
        ...explainer,
        html: '<section><div><label>Queue length <input id="count" type="range" min="1" max="5" value="3"></label></div><svg viewBox="0 0 900 650"><text id="state" x="30" y="100"></text></svg><p>Step through the queue to remove one item at a time.</p></section>',
        css: 'svg {width:100%} svg text {font-size:20px}',
      };
      const document = buildExplainerDocument(tall, 'layout-test');
      await layoutWindow.loadURL('data:text/html,<body style="margin:0"></body>');
      // A hang backstop: the frame says it is ready within a second or two.
      const layoutReady: unknown = await layoutWindow.webContents.executeJavaScript(`new Promise(resolve => {
        const frame = document.createElement('iframe');
        frame.sandbox = 'allow-scripts'; frame.style = 'width:100vw;height:100vh;border:0;display:block';
        addEventListener('message', e => { if (e.source === frame.contentWindow && e.data?.event === 'ready') resolve(true); });
        frame.srcdoc = ${JSON.stringify(document)}; document.body.append(frame);
        setTimeout(() => resolve(false), 30000);
      })`);
      assert.equal(layoutReady, true, 'the layout frame is ready');
      const frame = layoutWindow.webContents.mainFrame.frames.find((f) => f.url === 'about:srcdoc');
      assert.ok(frame);
      /** Polls the frame until `expression` is true; a timeout says what the frame showed. */
      const frameWait = async (expression: string) => {
        for (let i = 0; i < 300; i++) {
          if (await frame.executeJavaScript(expression)) return;
          // timing-ok: poll
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        const state: unknown = await frame.executeJavaScript(
          `({layout: document.documentElement.dataset.explainerLayout, size: [innerWidth, innerHeight], state: document.getElementById('state')?.textContent})`
        );
        throw new Error(`Layout frame timed out: ${expression}\n${JSON.stringify(state)}`);
      };
      /** The explainer has fitted its drawing for this size and mode (lib/explainer-document.ts). */
      const fitted = (width: number, height: number, fit: boolean) =>
        frameWait(`document.documentElement.dataset.explainerLayout === '${width}:${height}:${fit}'`);
      for (const [width, height] of [
        [1600, 700],
        [1050, 550],
        [800, 450],
      ]) {
        layoutWindow.setContentSize(width, height);
        await fitted(width, height, true);
        const metrics = (await frame.executeJavaScript(`({
          height: innerHeight, scrollHeight: document.documentElement.scrollHeight,
          width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
          svgWidth: document.querySelector('svg').getBoundingClientRect().width,
          textScale: document.querySelector('svg').getScreenCTM().a,
          controlFont: parseFloat(getComputedStyle(document.querySelector('input')).fontSize)
        })`)) as {
          height: number;
          scrollHeight: number;
          width: number;
          scrollWidth: number;
          svgWidth: number;
          textScale: number;
          controlFont: number;
        };
        assert.ok(metrics.scrollHeight <= metrics.height + 1, 'fitted diagram has no vertical scrolling');
        assert.ok(metrics.scrollWidth <= metrics.width + 1, 'fitted diagram has no horizontal scrolling');
        assert.ok(metrics.svgWidth <= 900, 'a wide window does not enlarge diagram labels');
        assert.ok(metrics.textScale >= 0.5, 'the diagram retains legible labels');
        assert.ok(metrics.controlFont >= 13, 'fitting does not shrink the input text');
      }
      const command = async (command: string) => {
        await layoutWindow.webContents.executeJavaScript(
          `document.querySelector('iframe').contentWindow.postMessage({type:'gnosis-explainer-control', token:'layout-test', command:${JSON.stringify(command)}}, '*')`
        );
      };
      await command('step');
      await frameWait(`document.getElementById('state').textContent === '2 items waiting'`);
      await command('actual-size');
      await fitted(800, 450, false);
      await command('fit');
      await fitted(800, 450, true);
      assert.equal(
        await frame.executeJavaScript('document.getElementById("state").textContent'),
        '2 items waiting',
        'changing layout retains the simulation state'
      );
      await frame.executeJavaScript(
        `{const input = document.getElementById('count'); input.value='5'; input.dispatchEvent(new Event('input', {bubbles:true}));}`
      );
      assert.equal(
        await frame.executeJavaScript('document.getElementById("state").textContent'),
        '5 items waiting',
        'moved controls retain their listeners'
      );
    } finally {
      layoutWindow.destroy();
    }
    console.log('browser: UI');
    const ui = new BrowserWindow({
      show: false,
      width: 1400,
      height: 1000,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    protectExplainerFrames(ui);
    async function waitFor(expression: string) {
      for (let i = 0; i < 50; i++) {
        if (await ui.webContents.executeJavaScript(expression)) return;
        // timing-ok: poll
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const text: unknown = await ui.webContents.executeJavaScript('document.body.innerText.slice(0, 2000)');
      throw new Error(`UI check timed out: ${expression}\n${String(text)}`);
    }
    const button = (text: string) =>
      `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
    try {
      await ui.loadFile(path.join(__dirname, 'ui.html'));
      await waitFor(`${button('Play')} && !${button('Play')}.disabled`);
      const frame = ui.webContents.mainFrame.frames.find((f) => f.url === 'about:srcdoc');
      assert.ok(frame);
      assert.equal(await frame.executeJavaScript('document.getElementById("state").textContent'), '3 items waiting');
      // The buttons reach the frame as messages; each step's text is what the frame shows once it has handled one.
      const frameState = async (expected: string) => {
        for (let i = 0; i < 100; i++) {
          if ((await frame.executeJavaScript('document.getElementById("state").textContent')) === expected) return;
          // timing-ok: poll
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(await frame.executeJavaScript('document.getElementById("state").textContent'), expected);
      };
      await ui.webContents.executeJavaScript(`${button('Step')}.click()`);
      await frameState('2 items waiting');
      await ui.webContents.executeJavaScript(`${button('Reset')}.click()`);
      await frameState('3 items waiting');
      await ui.webContents.executeJavaScript(`${button('Play')}.click()`);
      await waitFor(`!!${button('Pause')}`);
      await ui.webContents.executeJavaScript(`${button('Pause')}.click()`);
      await waitFor(`!!${button('Play')}`);
      await ui.webContents.executeJavaScript(`${button('Details & refine')}.click()`);
      await ui.webContents.executeJavaScript(`${button('queue.ts')}.click()`);
      await waitFor(`document.querySelector('pre')?.textContent.includes('queue.shift()')`);
      for (const instruction of ['two requests', 'fail']) {
        await ui.webContents.executeJavaScript(`{
          const input = document.querySelector('textarea');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(instruction)});
          input.dispatchEvent(new Event('input', {bubbles: true}));
        }`);
        await waitFor(`!${button('Refine')}.disabled`);
        await ui.webContents.executeJavaScript(`${button('Refine')}.click()`);
        await waitFor(
          instruction === 'fail'
            ? `document.body.textContent.includes('Example generation failed.')`
            : `document.querySelector('h1').textContent === 'Refined queue'`
        );
      }
      assert.equal(
        await ui.webContents.executeJavaScript(`document.querySelector('h1').textContent`),
        'Refined queue',
        'failed refinement keeps the previous artifact'
      );
      await ui.webContents.executeJavaScript(`${button('Add animated transitions')}.click()`);
      await waitFor(
        `document.querySelector('textarea').value === '' && !${button('Add animated transitions')}.disabled`
      );
      assert.equal(
        await ui.webContents.executeJavaScript(`document.querySelector('[role=alert]') === null`),
        true,
        'the animation refinement action generates a replacement'
      );
      await ui.webContents.executeJavaScript(`{
        const input = document.querySelector('textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'background');
        input.dispatchEvent(new Event('input', {bubbles:true}));
      }`);
      await waitFor(`!${button('Refine')}.disabled`);
      await ui.webContents.executeJavaScript(`${button('Refine')}.click()`);
      await ui.webContents.executeJavaScript(`${button('Back to explanation')}.click()`);
      await waitFor(`document.body.dataset.backgroundCompleted === 'true'`);
      assert.equal(
        await ui.webContents.executeJavaScript(`document.body.dataset.cancelled`),
        undefined,
        'closing the pane keeps generation running'
      );
      await waitFor(`document.body.textContent.includes('Returned to review')`);
    } finally {
      ui.destroy();
    }
    console.log('browser: motion');
    await testExplainerMotion();
    console.log(
      'Explainer browser checks passed: playback, input boundaries, errors, timeouts, host isolation, network, navigation, and React UI/refinement.'
    );
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

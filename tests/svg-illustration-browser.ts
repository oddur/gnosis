import { clickControl } from './workbench-controls';
import { loadWorkbenchPage, waitForWorkbenchQueue, screenshotsEnabled } from './workbench-ready';
import { buildSvgIllustrationDocument } from '../lib/svg-illustration-document';
import { SVG_MOTION_FIXTURE } from './fixtures/svg-motion';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { validateSvgIllustrationInBrowser } from '../src/explainer-validation';
import { normalizeSvgIllustration } from '../lib/svg-illustration';
import generated from './fixtures/illustration-generated.json';

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  // Every Electron await is bounded so a stuck step fails with its name instead of the runner's global timeout.
  const within = async <T>(label: string, promise: Promise<T>, ms = 15_000): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error(`Timed out after ${ms}ms: ${label}`)), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const js = async <T = unknown>(code: string): Promise<T> =>
    within(`executeJavaScript ${code.slice(0, 120)}`, win.webContents.executeJavaScript(code) as Promise<T>);
  const wait = async (condition: string) => {
    for (let i = 0; i < 160; i++) {
      if (await js(condition)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    const state = await js(
      "({count:document.querySelector('.mechanism-event-count')?.textContent,iframes:document.querySelectorAll('iframe').length,next:document.querySelector('[aria-label=\"Next illustration step\"]')?.disabled,screen:document.body.innerText.slice(0,1500)})"
    ).catch(String);
    throw Error(`Timed out: ${condition}\nState: ${JSON.stringify(state)}`);
  };
  // No finite animation is still running; looping ones (spinners) never finish.
  const still =
    "document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getComputedTiming().endTime===Infinity)";
  const click = async (label: string) =>
    js(
      `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}));if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click();})()`
    );
  const dir = path.resolve('.impeccable/review/svg-illustrations');
  fs.mkdirSync(dir, { recursive: true });
  const capture = async (name: string) => {
    win.show();
    win.focus();
    // The page has its size, fonts and no transition in flight.
    const [contentWidth, contentHeight] = win.getContentSize();
    await wait(`innerWidth===${contentWidth} && innerHeight===${contentHeight} && document.fonts.status==='loaded' && ${still}`);
    if (!screenshotsEnabled()) return;
    const image = await within(`capturePage ${name}`, win.webContents.capturePage());
    fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
  };
  // Closing the expanded view replaces its iframe, but the old frame stays in the frame tree until it
  // detaches, and executeJavaScript on it never settles. Wait for the single live, loaded illustration frame.
  const inner = async () => {
    for (let i = 0; i < 160; i++) {
      const frames = win.webContents.mainFrame.frames.filter((f) => !f.detached);
      if (frames.length === 1 && frames[0].url === 'about:srcdoc') return frames[0];
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error('Timed out waiting for a single live illustration frame');
  };
  const innerJs = async (code: string): Promise<unknown> => {
    const frame = await inner();
    return within(`frame executeJavaScript ${code.slice(0, 120)}`, frame.executeJavaScript(code));
  };
  /** Polls the illustration frame until `check` passes on what `code` returns. */
  const waitInner = async (code: string, check: (value: unknown) => boolean, label: string) => {
    let value: unknown;
    for (let i = 0; i < 160; i++) {
      value = await innerJs(code);
      if (check(value)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error(`Timed out in the illustration frame: ${label}; last ${code} was ${String(value).slice(0, 500)}`);
  };
  /** The frame shows `svg` and has finished animating to it. */
  const innerShows = (svg: unknown, label: string) =>
    waitInner(`[document.querySelector('svg').outerHTML, ${still}]`, (v) => (v as [unknown, boolean])[0] === svg && (v as [unknown, boolean])[1], label);
  const innerLeaves = (svg: unknown, label: string) =>
    waitInner(`[document.querySelector('svg').outerHTML, ${still}]`, (v) => (v as [unknown, boolean])[0] !== svg && (v as [unknown, boolean])[1], label);
  try {
    await loadWorkbenchPage(win,
      'data:text/html,' + encodeURIComponent(buildSvgIllustrationDocument(SVG_MOTION_FIXTURE, 'capture-test'))
    );
    await wait("!!document.querySelector('[data-motion-id]')");
    // CI desktops may disable animations. Exercise motion independently of the host preference.
    win.webContents.debugger.attach('1.3');
    await within(
      'Emulation.setEmulatedMedia no-preference',
      win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      })
    );
    // The document listens for commands from the moment it draws, and a capture waits for fonts itself.
    const sample = async () =>
      js<number>(`new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{removeEventListener('message',receive);reject(Error('Illustration capture timed out'));},10000);
      const receive=e=>{if(e.data?.token==='capture-test'&&e.data.event==='error'){
        clearTimeout(timer);removeEventListener('message',receive);reject(Error(e.data.message));return;
      }if(e.data?.token==='capture-test'&&e.data.event==='captured'){
        clearTimeout(timer);removeEventListener('message',receive);
        resolve(new DOMMatrix(getComputedStyle(document.querySelector('[data-motion-id]')).transform).e);
      }};
      addEventListener('message',receive);
      postMessage({type:'gnosis-illustration-control',token:'capture-test',command:'capture',scenario:0,index:1,transition:false},'*');
    })`);
    assert.equal(await sample(), 260, 'A capture lands on the frame it names');
    for (const result of generated) {
      const scene = normalizeSvgIllustration(result.slide.svgIllustration);
      assert.ok(scene);
      await within(`validate ${result.id}`, validateSvgIllustrationInBrowser(scene), 70_000);
    }
    const scene = normalizeSvgIllustration(generated[0]?.slide.svgIllustration);
    assert.ok(scene);
    const hostile = structuredClone(scene);
    hostile.scenarios[0].frames[0].svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 300"><script>parent.alert(1)</script></svg>';
    await assert.rejects(() => validateSvgIllustrationInBrowser(hostile), /Unsupported SVG element/);
    const clipped = structuredClone(scene);
    const viewBox = clipped.scenarios[0].frames[0].svg.match(/viewBox="([^"]+)"/)?.[1];
    assert.ok(viewBox);
    const width = Number(viewBox.split(/[\s,]+/)[2]);
    clipped.scenarios[0].frames[0].svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><text x="${width - 10}" y="30" font-size="18">This does not fit</text></svg>`;
    await assert.rejects(() => validateSvgIllustrationInBrowser(clipped), /outside canvas/);
    await loadWorkbenchPage(win, (process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'mechanisms.html'));
    await wait("!!document.querySelector('.svg-illustration iframe')");
    for (const result of generated) {
      await click(result.title);
      await wait("!!document.querySelector('.svg-illustration iframe')");
      assert.equal(await js("document.querySelector('iframe').getAttribute('sandbox')"), 'allow-scripts');
      for (const dark of [false, true]) {
        await js(`document.documentElement.classList.toggle('dark',${dark})`);
        for (const width of [1280, 1000]) {
          win.setSize(width, 900);
          await capture(`${result.id}-${dark ? 'dark' : 'light'}-${width}`);
          await js("document.querySelector('.svg-illustration').scrollIntoView({block:'start'})");
          await capture(`${result.id}-${dark ? 'dark' : 'light'}-${width}-figure`);
          await js('window.scrollTo(0,0)');
        }
      }
      await click('Expand illustration');
      await wait("!!document.querySelector('[role=dialog] iframe')");
      await capture(`${result.id}-expanded`);
      await click('Close');
      await wait("!!document.querySelector('.svg-illustration iframe')");
      assert.equal(await innerJs('typeof window.electronAPI'), 'undefined');
      const count = await js<number>(
        'Number(document.querySelector(\'[aria-label="Illustration timeline"]\')?.max??0)'
      );
      if (count) {
        await wait('!document.querySelector(\'[aria-label="Next illustration step"]\').disabled');
        const initial = await innerJs("document.querySelector('svg').outerHTML");
        await click('Next illustration step');
        await innerLeaves(initial, 'the next step replaces the first frame');
        await capture(`${result.id}-next`);
        await click('Previous illustration step');
        await innerShows(initial, 'the previous step shows the first frame again');
        await click('Play illustration');
        await wait("document.querySelector('.svg-illustration .mechanism-event-count').textContent.startsWith('2 /')");
        await click('Pause illustration');
      }
      if (result.id !== 'rotation') {
        await click('Previous version');
        await wait("!!document.querySelector('.mechanism-scene')");
        await click('New version');
        await wait("!!document.querySelector('.svg-illustration iframe')");
      }
    }
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary`);
    await waitForWorkbenchQueue(win.webContents);
    await js(
      `(()=>{const load=window.electronAPI.loadReview;window.electronAPI.loadReview=async(...args)=>{const review=await load(...args);const illustration=${JSON.stringify(generated[0].slide.svgIllustration)};const h=review.slides[0].diffHunks[0];for(const s of illustration.scenarios)for(const f of s.frames)f.evidence={filePath:h.filePath,startLine:parseInt(h.hunkHeader.split('+')[1])};return {...review,slides:[{...review.slides[0],title:'SVG integration fixture',narrative:'Check the illustration beside the code.',svgIllustration:illustration,d2Diagram:null,mermaidDiagram:null,mechanism:null}]};};})()`
    );
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    // A saved illustration shows in the diagram stack above the section's code (components/ExplanationDiagrams.tsx).
    await wait("!!document.querySelector('.review-code .explanation-diagrams .svg-illustration iframe')");
    assert.equal(await js("!!document.querySelector('.review-code .review-file-group')"), true);
    await js("document.querySelector('.svg-illustration').scrollIntoView({block:'start'})");
    await capture('slide-integration');
    await click('Show supporting code');
    await wait(
      "[...document.querySelectorAll('diffs-container')].some(el=>!!el.shadowRoot?.querySelector('[data-here]'))"
    );
    await loadWorkbenchPage(win,
      (process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'mechanisms.html') + '?motion-fixture'
    );
    await wait('!!document.querySelector(\'[aria-label="Next illustration step"]:not(:disabled)\')');
    const original = await innerJs("document.querySelector('svg').outerHTML");
    await click('Next illustration step');
    await wait("document.querySelector('.mechanism-event-count').textContent==='2 / 3'");
    await waitInner(
      `[document.querySelector('[data-motion-id]').getAttribute('transform'), ${still}]`,
      (v) => /260/.test(String((v as [unknown, boolean])[0])) && (v as [unknown, boolean])[1],
      'the second step moves the shape to 260'
    );
    await capture('motion-next');
    // Lose the expanded frame's first 'ready' announcement, as when it arrives before the player
    // listens. The player asks again when the frame loads, so its controls still enable.
    await js(
      `window.__droppedReady=0;window.addEventListener('message',e=>{if(!window.__droppedReady&&e.data?.type==='gnosis-illustration'&&e.data.event==='ready'){window.__droppedReady=1;e.stopImmediatePropagation()}})`
    );
    await click('Expand illustration');
    await wait("!!document.querySelector('[role=dialog] iframe')");
    await wait('!document.querySelector(\'[aria-label="Next illustration step"]\').disabled');
    assert.equal(await js('window.__droppedReady'), 1, 'a ready announcement was dropped');
    assert.equal(await js("document.querySelector('.mechanism-event-count').textContent"), '2 / 3');
    await click('Previous illustration step');
    await innerShows(original, 'the previous step shows the first frame again');
    await click('Play illustration');
    await wait("document.querySelector('.mechanism-event-count').textContent==='2 / 3'");
    await click('Pause illustration');
    await js(
      `(()=>{const select=document.querySelector('[aria-label="Illustration scenario"]');select.value='1';select.dispatchEvent(new Event('change',{bubbles:true}));})()`
    );
    assert.equal(await js("document.querySelector('.mechanism-event-count').textContent"), '1 / 3');
    // The frame hears of the new scenario by message.
    await waitInner(
      "document.querySelector('[data-motion-id]').getAttribute('transform')",
      (v) => /460/.test(String(v)),
      'the second scenario starts at 460'
    );

    // The illustration frame runs in its own process, which the page's emulation does not reach (CI showed its
    // matchMedia still false). Attach to the frame's target and emulate there too.
    const frameSessions: string[] = [];
    win.webContents.debugger.on('message', (_event, method: string, params: { sessionId?: string; targetInfo?: { type?: string } }) => {
      if (method === 'Target.attachedToTarget' && params.targetInfo?.type === 'iframe' && params.sessionId)
        frameSessions.push(params.sessionId);
    });
    await within(
      'Target.setAutoAttach',
      win.webContents.debugger.sendCommand('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      })
    );
    const reduce = { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] };
    await within('Emulation.setEmulatedMedia reduce', win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', reduce));
    for (const session of frameSessions)
      await within(
        'Emulation.setEmulatedMedia reduce in the frame',
        win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', reduce, session)
      );
    // The frame reads the preference when it draws the next step.
    await waitInner("matchMedia('(prefers-reduced-motion: reduce)').matches", (v) => v === true, `the frame prefers reduced motion (frame sessions: ${frameSessions.length})`);
    const beforeReduced = await innerJs("document.querySelector('svg').outerHTML");
    await click('Next illustration step');
    // The step has drawn (it arrives by message), and drew without animating.
    await waitInner("document.querySelector('svg').outerHTML", (v) => v !== beforeReduced, 'the next step draws');
    assert.equal(await innerJs('document.getAnimations().length'), 0);
    win.webContents.debugger.detach();
    console.log('SVG illustration browser checks passed. Captures: ' + dir);
  } catch (error) {
    console.error(error);
    // Say whether the player reported a load error or is still waiting for its frame.
    console.error(
      await js(
        `({iframes:document.querySelectorAll('iframe').length,status:[...document.querySelectorAll('.svg-illustration [role=alert],.svg-illustration [role=status]')].map(e=>e.textContent.trim()).slice(0,3),next:document.querySelector('[aria-label="Next illustration step"]')?.disabled})`
      ).catch(() => 'Illustration state unavailable')
    );
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode === 1 ? 1 : 0);
  }
});

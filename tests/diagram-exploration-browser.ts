import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { EXPLORATION_FIXTURE } from './fixtures/diagram-exploration';
import generated from './fixtures/architecture-generated.json';
import { normalizeSvgIllustration } from '../lib/svg-illustration';
import { validateSvgIllustrationInBrowser } from '../src/explainer-validation';
import { waitSettled, screenshotsEnabled } from './workbench-ready';

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  // A script that throws only says "Script failed to execute"; name it.
  const js = <T = unknown>(code: string): Promise<T> =>
    (win.webContents.executeJavaScript(code) as Promise<T>).catch((error: unknown) => {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nScript: ${code.slice(0, 400)}`);
    });
  // The explorer draws a target for each entity the drawing reported bounds for. Each page keeps the drawing's last
  // reports (event, how many bounds, how many of them usable), so a dump shows where the targets came from.
  win.webContents.on('dom-ready', () => {
    win.webContents
      .executeJavaScript(
        "window.__drawingReports=[];addEventListener('message',e=>{const d=e.data;if(d?.type!=='gnosis-illustration')return;const b=Array.isArray(d.bounds)?d.bounds:null;window.__drawingReports.push([Math.round(performance.now()),d.event,b?b.length:'-',b?b.filter(x=>[x.x,x.y,x.width,x.height].every(Number.isFinite)&&x.width>0&&x.height>0).length:'-']);window.__drawingReports=window.__drawingReports.slice(-12)});void 0"
      )
      .catch((error: unknown) => console.log(`The drawing reports are not recorded on this page: ${String(error)}`));
  });
  /** The explorer's state, for a failure. */
  const state = () =>
    js(
      "({inspector:document.querySelector('.diagram-inspector h3')?.textContent,targets:[...document.querySelectorAll('.diagram-entity-target')].map(b=>b.getAttribute('aria-label')+' '+Math.round(b.getBoundingClientRect().width)),nodes:document.querySelectorAll('.react-flow__node-entity').length,frames:[...document.querySelectorAll('.svg-illustration iframe')].map(f=>{const r=f.getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height)}),reports:window.__drawingReports,settled:window.__gnosisSettled?.settled('diagram-explorer'),now:Math.round(performance.now()),dialog:!!document.querySelector('[role=dialog]'),focus:document.activeElement?.outerHTML.slice(0,200),hasFocus:document.hasFocus(),size:[innerWidth,innerHeight],running:document.getAnimations().filter(a=>a.playState==='running').length,body:document.body.innerText.slice(0,1500)})"
    ).catch((error: unknown) => String(error));
  const wait = async (condition: string) => {
    for (let i = 0; i < 180; i++) {
      if (await js(condition)) return;
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error(`Timed out: ${condition}\n${JSON.stringify(await state())}`);
  };
  /** Fonts loaded and no transition still running (an endless spinner does not count). */
  const painted = () =>
    wait(
      "document.fonts.status==='loaded'&&document.getAnimations().every(a=>a.playState!=='running'||a.effect?.getComputedTiming().endTime===Infinity)"
    );
  /** Sent keys count as handled once the page has seen their keyup. */
  const keyups = () => js<number>('window.__keyups??0');
  /** A page expression for the visible button with this text or label. */
  const button = (label: string) =>
    `[...document.querySelectorAll('button')].find(b=>b.getBoundingClientRect().width&&(b.textContent.trim()===${JSON.stringify(label)}||b.getAttribute('aria-label')===${JSON.stringify(label)}))`;
  /** Waits for the button (an explorer target shows once the drawing has reported usable bounds), then clicks it. */
  const click = async (label: string) => {
    await wait(`!!${button(label)}`);
    await js(
      `(()=>{const b=${button(label)};if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click();})()`
    ).catch(async (error: unknown) => {
      throw Error(`${String(error)}\n${JSON.stringify(await state())}`);
    });
  };
  /** The explorer is fitted and its drawing (the frame on screen now) has reported usable entity bounds. */
  const explorerSettled = () =>
    waitSettled(win.webContents, 'diagram-explorer').catch(async (error: unknown) => {
      throw Error(`${error instanceof Error ? error.message : String(error)}\n${JSON.stringify(await state())}`);
    });
  const dir = path.resolve('.impeccable/review/diagram-exploration');
  fs.mkdirSync(dir, { recursive: true });
  const capture = async (name: string) => {
    await painted();
    if (!screenshotsEnabled()) return;
    fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  };
  const base = (process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'mechanisms.html');
  try {
    await validateSvgIllustrationInBrowser(EXPLORATION_FIXTURE);
    const tall = structuredClone(EXPLORATION_FIXTURE);
    tall.scenarios[0].frames[0].svg = tall.scenarios[0].frames[0].svg.replace('0 0 560 300', '0 0 560 470');
    await validateSvgIllustrationInBrowser(tall); // Must measure after the iframe's aspect-ratio resize.
    const moving = structuredClone(EXPLORATION_FIXTURE);
    moving.scenarios[0].frames.push({
      ...moving.scenarios[0].frames[0],
      svg: moving.scenarios[0].frames[0].svg.replace(
        'data-entity-id="review"',
        'data-entity-id="review" transform="translate(4 0)"'
      ),
    });
    await assert.rejects(() => validateSvgIllustrationInBrowser(moving), /Keep participant geometry stable/);
    const missing = structuredClone(EXPLORATION_FIXTURE);
    assert.ok(missing.exploration);
    missing.exploration.entities[0].id = 'absent';
    await assert.rejects(() => validateSvgIllustrationInBrowser(missing), /exactly one/);
    await win.loadURL(base + '?exploration-fixture');
    await wait("!!document.querySelector('.svg-illustration iframe')");
    await js("addEventListener('keyup',()=>{window.__keyups=(window.__keyups??0)+1},true)");
    // The drawing listens for clicks once its script has run. Clicking again selects the same entity, so click until
    // the selection shows.
    const cache = `document.querySelector('[data-entity-id="cache"]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}))`;
    for (let i = 0; ; i++) {
      const inner = win.webContents.mainFrame.frames.find((f) => f.url === 'about:srcdoc');
      // A frame that is still loading may refuse the script; the loop tries again.
      if (inner) await inner.executeJavaScript(cache).catch(() => undefined);
      if (await js("document.querySelector('.diagram-inspector h3')?.textContent==='Revision cache'")) break;
      if (i >= 180) await wait("document.querySelector('.diagram-inspector h3')?.textContent==='Revision cache'");
      // timing-ok: poll
      await new Promise((r) => setTimeout(r, 50));
    }
    await click('Explore diagram');
    await wait("document.querySelectorAll('.diagram-entity-target').length===3");
    // The view fits the canvas in a frame after the canvas is measured (and after a window resize settles); where the
    // test clicks below is only right once that fit has run.
    await explorerSettled();
    await capture('fixture-expanded');
    const before = await js(
      "[...document.querySelectorAll('.react-flow__node-entity')].map(n=>[n.style.transform,n.style.width,n.style.height])"
    );
    const target = await js<{ x: number; y: number }>(
      `(()=>{const r=document.querySelector('[aria-label="Inspect Review"]').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`
    );
    await js(
      `window.lastPointerDown=null;addEventListener('pointerdown',e=>{window.lastPointerDown=[e.clientX,e.clientY,e.target.outerHTML.slice(0,200)]},{capture:true,once:true})`
    );
    win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...target });
    win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...target });
    await wait("document.querySelector('.diagram-inspector h3')?.textContent==='Review'").catch(
      async (error: unknown) => {
        // Where the click went, and where Review is now.
        const state = await js(
          `JSON.stringify({clicked:${JSON.stringify(target)},pointerDown:window.lastPointerDown,review:document.querySelector('[aria-label="Inspect Review"]')?.getBoundingClientRect(),at:document.elementFromPoint(${target.x},${target.y})?.outerHTML.slice(0,200),settled:window.__gnosisSettled?.settled('diagram-explorer')})`
        ).catch(String);
        throw Error(`${(error as Error).message}\n${String(state)}`);
      }
    );
    await wait("[...document.querySelectorAll('.react-flow__node-entity')].every(n=>n.style.visibility==='visible')");
    await click('Inspect connection: Read file');
    await wait("document.querySelector('.diagram-inspector h3')?.textContent==='Read file'");
    assert.deepEqual(
      await js(
        "[...document.querySelectorAll('.react-flow__node-entity')].map(n=>[n.style.transform,n.style.width,n.style.height])"
      ),
      before
    );
    await click('Show code');
    await wait("!document.querySelector('[role=dialog]')");
    await wait("document.querySelector('[data-source-line=\"3\"]')?.getAttribute('data-selected')==='true'");
    await click('Explore diagram');
    await wait("document.querySelectorAll('.diagram-entity-target').length===3");
    // The targets show at once from the bounds the inline drawing reported; the explorer's own drawing reports after
    // it loads. Once it has, no report may take a target away: Backspace below must leave all three.
    await explorerSettled();
    // Whether the OS hands the window focus depends on the runner; emulated focus makes the page focused regardless.
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    win.focus();
    // Focus can sit inside the illustration's sandboxed iframe (one CI run: activeElement was the iframe, so the page
    // never reported focus). Focusing the target from the page takes it back from the frame; then wait for both.
    await js(`document.querySelector('[aria-label="Inspect Preloader"]').focus()`);
    await wait("document.hasFocus() && document.activeElement?.getAttribute('aria-label')==='Inspect Preloader'");
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await wait("document.querySelector('.diagram-inspector h3')?.textContent==='Preloader'");
    const beforeBackspace = await keyups();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
    // Backspace has been handled (its keydown ran first) and left the diagram as it was.
    await wait(`(window.__keyups??0)>${beforeBackspace}`);
    const kept = await js<number>("document.querySelectorAll('.diagram-entity-target').length");
    if (kept !== 3) assert.fail(`Backspace left ${kept} of 3 entity targets\n${JSON.stringify(await state())}`);
    await click('Zoom in');
    await click('Fit diagram');
    await click('Clear diagram selection');
    await capture('fixture-overview-light');
    await js("document.documentElement.classList.add('dark')");
    await capture('fixture-overview-dark');
    win.setSize(620, 850);
    await wait(`innerWidth===${win.getContentSize()[0]}`);
    await capture('fixture-narrow');
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    win.setSize(1280, 900);
    for (const result of generated as { id: string; title: string; slide: { svgIllustration?: unknown } }[]) {
      const scene = normalizeSvgIllustration(result.slide.svgIllustration);
      assert.ok(scene, `No illustration: ${result.id}`);
      await validateSvgIllustrationInBrowser(scene);
      await win.loadURL(base + '?architecture');
      await wait("!!document.querySelector('.svg-illustration iframe')");
      await click(result.title);
      await wait("document.querySelectorAll('.gallery-source-token').length>10");
      await capture(result.id + '-inline-light');
      await click(scene.exploration ? 'Explore diagram' : 'Expand illustration');
      await wait("!!document.querySelector('[role=dialog] iframe')");
      // The explorer shows its entities once the drawing reported where they are; then the dialog stops moving.
      if (scene.exploration) {
        await wait(
          "(n=>n.length>0&&n.every(e=>e.style.visibility==='visible'))([...document.querySelectorAll('.react-flow__node-entity')])"
        );
        await explorerSettled();
      }
      await painted();
      const drawingSize = await js<{ drawing: number; frame: number }>(
        `(()=>{const drawing=document.querySelector('.react-flow__node-drawing'),frame=document.querySelector('[role=dialog] iframe');return {drawing:drawing?.getBoundingClientRect().height??0,frame:frame.getBoundingClientRect().height};})()`
      );
      if (scene.exploration)
        assert.ok(
          Math.abs(drawingSize.drawing - drawingSize.frame) < 2,
          'SVG and selection overlays must share the same canvas extent'
        );
      await capture(result.id + '-expanded-light');
      if (scene.exploration) {
        assert.equal(
          await js(
            `(()=>{const viewport=document.querySelector('.diagram-explorer-viewport').getBoundingClientRect(),tools=document.querySelector('.diagram-explorer-tools').getBoundingClientRect();return tools.top>=viewport.bottom-1;})()`
          ),
          true,
          'Viewport controls must not cover the drawing'
        );
      }
      if (scene.exploration) {
        await click('Inspect ' + scene.exploration.entities[0].label);
        await capture(result.id + '-selected-light');
      }
      await js("document.documentElement.classList.add('dark')");
      await capture(result.id + '-expanded-dark');
    }
    console.log(
      'Diagram exploration: geometry, identities, inline selection, stable map, relationships, source navigation, keyboard and themes passed.'
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(Number(process.exitCode ?? 0));
  }
});

import { clickControl } from './workbench-controls';
import { captureStill, loadWorkbenchPage, waitFor, waitForStill, waitForValue, waitForWorkbenchQueue, screenshotsEnabled, settleStill } from './workbench-ready';
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  let section = 1;
  // Mermaid selectors read the current explanation section's diagram.
  const scoped = (code: string) =>
    code.replace(/document\.querySelector\('([.]mermaid-(?:diagram|preview|expand)[^']*)'\)/g,
      (_, selector: string) => `document.querySelector('[data-explanation-section="${section}"] ${selector}')`);
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(scoped(code)).catch((e: unknown) => {
      throw new Error(`${code}: ${String(e)}`);
    }) as Promise<T>;
  const wait = (expression: string) => waitFor(win.webContents, scoped(expression));
  const click = async (name: string) => {
    await js(
      `(()=>{const d=document.querySelector('[role=dialog]');const b=[...(d??document).querySelectorAll('button')].find(b=>b.getBoundingClientRect().width && (!b.closest('[data-explanation-section]') || b.closest('[data-explanation-section]').dataset.explanationSection===${JSON.stringify(String(section))}) && (b.textContent.trim()===${JSON.stringify(name)} || b.getAttribute('aria-label')===${JSON.stringify(name)} || b.title===${JSON.stringify(name)}));if(!b)throw Error('Missing button');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));b.click()})()`
    );
  };
  const shots = path.resolve('.impeccable/review/mermaid');
  fs.mkdirSync(shots, { recursive: true });
  const capture = async (name: string) => {
    if (process.platform === 'darwin') app.show();
    win.show();
    win.focus();
    await js(
      "if (!document.querySelector('[role=dialog]')) document.querySelector('.mermaid-diagram')?.scrollIntoView({block:'center'})"
    );
    if (!screenshotsEnabled()) return settleStill(win);
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  // The inline canvas (components/DiagramCanvas.tsx): readable scale, the whole height in the page, and only width
  // may overflow, panned sideways.
  // The canvas lays its view out after the diagram or its width changes, so this waits until it holds.
  const previewWhole = (message?: string) =>
    waitForValue(win.webContents, scoped(`(()=>{
    const canvas=document.querySelector('.mermaid-diagram .diagram-canvas'),art=canvas?.querySelector('.diagram-canvas-art');
    if(!canvas||!art||!art.querySelector('svg'))return false;
    const c=canvas.getBoundingClientRect(),a=art.getBoundingClientRect(),inner=canvas.clientHeight;
    return Math.abs(inner-(a.height+32))<=1.5 && a.top>=c.top && a.bottom<=c.bottom+0.5 && Number(canvas.dataset.scale)>=0.85;
  })()`), true, message);
  const scale = () => js<number>("Number(document.querySelector('.mermaid-diagram .diagram-canvas').dataset.scale)");
  const expandedScale = () => js<number>("Number(document.querySelector('[role=dialog] .diagram-canvas').dataset.scale)");
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?pr-summary`);
    await js("document.title='Gnosis — automated Mermaid checks'");
    await waitForWorkbenchQueue(win.webContents);
    const tall = `flowchart TD
      A[Check migration state] --> B[Prepare tables online]
      B --> C[Stop gameplay and wait for pods]
      C --> D[Attach partitions in one transaction]
      D -->|Archive enabled| E[Run first archive]
      D -->|Archive disabled| F[Restore gameplay]
      E -->|Complete or incomplete| F
      F --> G[Validate constraints]`;
    const wide = `flowchart LR
      A[Accept producer request] --> B[Reserve queue capacity]
      B --> C[Store pending command]
      C --> D[Notify the waiting worker]
      D --> E[Dispatch the next batch]
      E --> F[Record command results]
      F --> G[Release reserved capacity]
      G --> H[Wake waiting producers]`;
    await js(`(()=>{const read=window.electronAPI.loadReview;window.electronAPI.loadReview=async(...args)=>{
      const review=await read(...args), first=review.slides[0];
      return {...review,slides:[${JSON.stringify(tall)},${JSON.stringify(wide)},'flowchart LR\\n A[broken'].map((chart,index)=>({...first,id:'diagram-topic-'+index,slideNumber:index+1,title:['Deployment conversion and first archive','Command processing pipeline','Invalid diagram fallback'][index],narrative:'Preparation runs while gameplay is online. The deployment then attaches the partitions and restores gameplay after the optional archive.\\n\\nThe diagram shows where the two archive paths rejoin.',mermaidDiagram:chart,explainer:null,explainerIdea:null}))};
    };})()`);
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await clickControl(win.webContents, 'openExplanation');
    await wait("!!document.querySelector('.explanation-reader')");
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    // A saved diagram shows in the diagram stack above the section's code (components/ExplanationDiagrams.tsx).
    await wait("!!document.querySelector('.review-code .explanation-diagrams .mermaid-diagram .diagram-canvas-svg > svg')");
    assert.equal(await js("!!document.querySelector('.review-narrative .mermaid-diagram')"), false);
    assert.equal(await js("!!document.querySelector('.review-code .review-file-group')"), true);
    await previewWhole('A tall graph shows its whole height in the page, at a readable scale');
    assert.equal(
      await js("document.querySelector('.mermaid-diagram .diagram-canvas').getBoundingClientRect().height>400"),
      true,
      'The tall graph is not shrunk to a fixed preview height'
    );
    // Controls appear on hover or focus and stay reachable from the keyboard.
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
    await wait("getComputedStyle(document.querySelector('.mermaid-diagram .diagram-canvas-controls')).opacity==='0'");
    await js("document.querySelector('.mermaid-diagram .diagram-canvas-viewport').focus()");
    await wait("getComputedStyle(document.querySelector('.mermaid-diagram .diagram-canvas-controls')).opacity==='1'");
    for (const name of ['Zoom out', 'Zoom in', 'Fit diagram', 'Reset view', 'Expand diagram', 'Copy diagram source'])
      assert.equal(await js(`!!document.querySelector('.mermaid-diagram [aria-label="${name}"]')`), true, name);
    for (const [width, height, name] of [
      [1280, 800, 'desktop'],
      [1760, 1440, 'user-1760'],
      [1024, 768, 'laptop'],
      [640, 740, 'mobile'],
    ] as const) {
      win.setSize(width, height);
      await wait(`innerWidth===${win.getContentSize()[0]}`);
      // The canvas lays out again once the resize settles: wait until its view was computed for its current width.
      await wait(
        "(()=>{const c=document.querySelector('.mermaid-diagram .diagram-canvas');return !!c?.querySelector('.diagram-canvas-svg > svg')&&c.clientWidth>0&&Number(c.dataset.width)===c.clientWidth})()"
      );
      await js("document.querySelector('.mermaid-diagram').scrollIntoView({block:'center'})");
      await capture(name);
      await previewWhole(`${width}px preview shows the whole height at a readable scale`);
      assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'), true);
    }
    win.setSize(1280, 800);
    await wait(`innerWidth===${win.getContentSize()[0]}`);
    await wait(
      "(()=>{const c=document.querySelector('.mermaid-diagram .diagram-canvas');return c.clientWidth>0&&Number(c.dataset.width)===c.clientWidth})()"
    );
    // Zooming in inside the box pans; 0 resets to the whole height.
    const initial = await scale();
    await click('Zoom in');
    await wait(`Number(document.querySelector('.mermaid-diagram .diagram-canvas').dataset.scale)>${initial}`);
    await js("document.querySelector('.mermaid-diagram .diagram-canvas-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'0',bubbles:true}))");
    await wait(`Number(document.querySelector('.mermaid-diagram .diagram-canvas').dataset.scale)===${initial}`);
    await previewWhole();
    await click('Expand diagram');
    await wait("!!document.querySelector('[role=dialog] .diagram-canvas-svg > svg')");
    assert.equal(
      await js("document.querySelector('[role=dialog]').textContent.includes('Deployment conversion')"),
      true
    );
    await capture('expanded');
    await click('Fit diagram');
    await wait(
      "(()=>{const c=document.querySelector('[role=dialog] .diagram-canvas').getBoundingClientRect(),a=document.querySelector('[role=dialog] .diagram-canvas-art').getBoundingClientRect();return a.top>=c.top&&a.bottom<=c.bottom+0.5&&a.left>=c.left&&a.right<=c.right+0.5})()"
    );
    await capture('expanded-fit');
    const fitted = await expandedScale();
    await click('Zoom in');
    await click('Zoom in');
    await wait(`Number(document.querySelector('[role=dialog] .diagram-canvas').dataset.scale)>${fitted * 1.5}`);
    assert.equal(
      await js("(()=>{const el=document.querySelector('[role=dialog]');return el.scrollHeight<=el.clientHeight+1})()"),
      true,
      'Only the canvas moves; controls stay visible'
    );
    await capture('expanded-readable');
    // Real Electron pointer capture, release, and panning.
    const artTop = () => js<number>("document.querySelector('[role=dialog] .diagram-canvas-art').getBoundingClientRect().top");
    const before = await artTop();
    const point = await js<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('[role=dialog] .diagram-canvas-viewport').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()"
    );
    win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    await wait("document.querySelector('[role=dialog] .diagram-canvas').dataset.dragging==='true'");
    win.webContents.sendInputEvent({ type: 'mouseMove', modifiers: ['leftbuttondown'], x: point.x, y: point.y - 120 });
    await wait(`document.querySelector('[role=dialog] .diagram-canvas-art').getBoundingClientRect().top<${before - 50}`);
    win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: point.x, y: point.y - 120 });
    await wait("document.querySelector('[role=dialog] .diagram-canvas').dataset.dragging==='false'");
    // Arrow keys pan the focused canvas.
    const panned = await artTop();
    await js(
      "document.querySelector('[role=dialog] .diagram-canvas-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))"
    );
    await wait(`document.querySelector('[role=dialog] .diagram-canvas-art').getBoundingClientRect().top>${panned}`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait("!document.querySelector('[role=dialog]')");
    await wait("document.activeElement===document.querySelector('.mermaid-diagram [aria-label=\"Expand diagram\"]')");
    await js("document.documentElement.classList.add('dark')");
    await wait("!!document.querySelector('.mermaid-diagram[data-theme=dark] .diagram-canvas-svg > svg')");
    await capture('dark');
    section++;
    await js(`window.selectOption('[aria-label="Explanation section"]', '${section}')`);
    await wait("document.querySelector('.mermaid-diagram')?.textContent.includes('Wake waiting producers')");
    await wait("document.querySelector('.mermaid-diagram .diagram-canvas').clientWidth>0");
    // A graph far wider than the column keeps Mermaid's natural scale and pans sideways instead of shrinking its text.
    assert.equal(await scale(), 1, 'A wide graph keeps readable text');
    await previewWhole('A wide graph shows its whole height');
    assert.equal(
      await js("(()=>{const c=document.querySelector('.mermaid-diagram .diagram-canvas'),a=c.querySelector('.diagram-canvas-art');return a.getBoundingClientRect().width>c.clientWidth})()"),
      true
    );
    const labelHeight = await js<number>(
      "Math.max(...[...document.querySelectorAll('.mermaid-diagram .diagram-canvas .nodeLabel')].map(e=>e.getBoundingClientRect().height))"
    );
    assert.ok(labelHeight >= 14, `Node labels render at body-text height (${labelHeight}px)`);
    // A plain vertical wheel over the diagram scrolls the page; a sideways swipe pans the wide graph.
    await js("document.querySelector('.mermaid-diagram').scrollIntoView({block:'center'})");
    // The canvas has laid out at its size and nothing moves, so the point aimed at below is still over the canvas when
    // the wheel arrives.
    await previewWhole('The wide graph holds its layout before the wheel');
    await waitForStill(win.webContents);
    const wheelAt = await js<{ x: number; y: number }>(
      "(()=>{const r=document.querySelector('.mermaid-diagram .diagram-canvas-viewport').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()"
    );
    const scroller = "(()=>{let e=document.querySelector('.mermaid-diagram').parentElement;while(e&&!(/(auto|scroll)/.test(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight))e=e.parentElement;return e??document.scrollingElement})()";
    const scrollTop = () => js<number>(`${scroller}.scrollTop`);
    const pageBefore = await scrollTop();
    // Records each wheel the page gets: where, on what, and whether a handler cancelled it (the bubble listener on
    // window runs after the canvas's own), so a scroll that never comes says why.
    await js(`window.wheels=[];addEventListener('wheel',e=>window.wheels.push({x:e.clientX,y:e.clientY,dy:e.deltaY,target:e.target?.className?.baseVal??e.target?.className}),{capture:true,passive:true});addEventListener('wheel',e=>{const w=window.wheels.at(-1);if(w)w.prevented=e.defaultPrevented},{passive:true});void 0`);
    // The pointer enters the window first: a wheel is delivered where the pointer is.
    win.webContents.sendInputEvent({ type: 'mouseMove', ...wheelAt });
    win.webContents.sendInputEvent({ type: 'mouseWheel', ...wheelAt, deltaX: 0, deltaY: -120 });
    await waitFor(win.webContents, scoped(`${scroller}.scrollTop!==${pageBefore}`), {
      label: `the page to scroll from ${pageBefore} after a wheel at ${JSON.stringify(wheelAt)}`,
      dump: scoped(
        `(()=>{const s=${scroller},c=document.querySelector('.mermaid-diagram .diagram-canvas'),v=c?.querySelector('.diagram-canvas-viewport')?.getBoundingClientRect();return {scroller:s===document.scrollingElement?'document':s?.className,scrollTop:s?.scrollTop,scrollHeight:s?.scrollHeight,clientHeight:s?.clientHeight,wheels:window.wheels,hit:document.elementFromPoint(${wheelAt.x},${wheelAt.y})?.className?.baseVal??document.elementFromPoint(${wheelAt.x},${wheelAt.y})?.className,viewport:v&&[v.x,v.y,v.width,v.height].map(Math.round),scale:c?.dataset.scale,hasFocus:document.hasFocus()}})()`
      ),
    });
    assert.equal(await scale(), 1, 'A plain wheel does not zoom');
    const artLeft = () => js<number>("document.querySelector('.mermaid-diagram .diagram-canvas-art').getBoundingClientRect().left");
    const left = await artLeft();
    await js(
      "(()=>{const v=document.querySelector('.mermaid-diagram .diagram-canvas-viewport'),r=v.getBoundingClientRect();v.dispatchEvent(new WheelEvent('wheel',{deltaX:80,deltaY:0,clientX:r.x+20,clientY:r.y+20,bubbles:true,cancelable:true}))})()"
    );
    await wait(`document.querySelector('.mermaid-diagram .diagram-canvas-art').getBoundingClientRect().left<${left}`);
    // ⌘/Ctrl-wheel (and a trackpad pinch) zooms at the pointer instead of zooming the page.
    await js(
      "(()=>{const v=document.querySelector('.mermaid-diagram .diagram-canvas-viewport'),r=v.getBoundingClientRect();window.ctrlWheel=new WheelEvent('wheel',{deltaY:-100,ctrlKey:true,clientX:r.x+40,clientY:r.y+40,bubbles:true,cancelable:true});v.dispatchEvent(window.ctrlWheel)})()"
    );
    assert.equal(await js('window.ctrlWheel.defaultPrevented'), true);
    await wait("Number(document.querySelector('.mermaid-diagram .diagram-canvas').dataset.scale)>1");
    await click('Reset view');
    await wait("Number(document.querySelector('.mermaid-diagram .diagram-canvas').dataset.scale)===1");
    await capture('wide');
    await click('Expand diagram');
    await wait("!!document.querySelector('[role=dialog] .diagram-canvas-svg > svg')");
    await click('Fit diagram');
    await wait(
      "(()=>{const c=document.querySelector('[role=dialog] .diagram-canvas').getBoundingClientRect(),a=document.querySelector('[role=dialog] .diagram-canvas-art').getBoundingClientRect();return a.left>=c.left&&a.right<=c.right+0.5})()"
    );
    await capture('wide-expanded');
    await click('Close');
    await wait("!document.querySelector('[role=dialog]')");
    section++;
    await js(`window.selectOption('[aria-label="Explanation section"]', '${section}')`);
    await wait("document.querySelector('.mermaid-diagram')?.textContent.includes('Could not render this diagram')");
    assert.match(await js<string>("document.querySelector('.mermaid-diagram pre').textContent"), /A\[broken/);
    await capture('invalid');
    console.log(
      'Mermaid browser checks passed: placement, readable scale, whole height, pan/zoom/wheel, resize, themes, keyboard/focus, source fallback.'
    );
  } catch (error) {
    console.error(error);
    await capture('failure');
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, settleStill, waitFor, waitForWorkbenchQueue } from './workbench-ready';

/**
 * Explanation diagrams in the reader (components/ExplanationDiagrams.tsx, docs/diagrams.md), on the workbench fixture's
 * `?explanation-diagrams` review (tests/fixtures/explanation-diagrams.ts): the overview's diagrams under the summary,
 * a section's stack above its code with architecture first, the role marks, a placeholder for a diagram being drawn,
 * no slot for a failed one, Draw, the theme switch re-rendering Mermaid, click-to-code, hover, the text version, each
 * place's own fold (open by default, never kept across a restart), an older saved illustration in the new slot, and the Diagrams setting.
 */
void app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = <T = unknown>(code: string) =>
    win.webContents.executeJavaScript(code).catch((e: unknown) => {
      throw new Error(`${code}: ${String(e)}`);
    }) as Promise<T>;
  const dump =
    "({stacks:[...document.querySelectorAll('.explanation-diagrams')].map(s=>s.dataset.diagramPlace+':'+[...s.querySelectorAll('.explanation-diagram-card')].map(c=>c.dataset.diagramId+'/'+c.className).join(',')),rendered:[...document.querySelectorAll('.explanation-diagram-mermaid')].map(e=>e.dataset.rendered),settled:window.__gnosisSettled?.settled('explanation-diagrams'),dark:document.documentElement.classList.contains('dark'),folded:[...document.querySelectorAll('.explanation-diagrams[data-collapsed]')].map(s=>s.dataset.diagramPlace),legacy:localStorage.getItem('gnosis-explanation-diagrams-collapsed'),active:document.activeElement?.outerHTML.slice(0,120)})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  // A diagram's drawn nodes on a timeout: each node's id, data-node, classes and role, the linked count, and the drawing.
  const nodesDump = (card: string) =>
    `(()=>{const c=${card};if(!c)return 'no card';const m=c.querySelector('.explanation-diagram-mermaid');return {nodes:[...c.querySelectorAll('g.node')].map(g=>[g.id,g.getAttribute('data-id'),g.dataset.node,g.getAttribute('class'),g.getAttribute('role')].join('|')),linked:c.querySelectorAll('.dg-linked').length,rendered:m?.dataset.rendered,direction:m?.dataset.direction,svgs:c.querySelectorAll('svg').length}})()`;
  const waitNodes = (card: string, expression: string, label: string) => waitFor(win.webContents, expression, { label, dump: `({card:${nodesDump(card)},page:${dump}})` });
  const shots = path.resolve('.impeccable/review/explanation-diagrams');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const section = (n: number) => `document.querySelector('[data-explanation-section="${n}"]')`;
  const openExplanation = async () => {
    await waitForWorkbenchQueue(win.webContents);
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open AI explanation')");
    await js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Open AI explanation').click()");
    await wait("!!document.querySelector('.explanation-reader')");
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?explanation-diagrams&theme=light`);
    await js("document.title='Gnosis — explanation diagram checks'");
    await openExplanation();

    // The overview: both diagrams under the summary, architecture first, before the reading list in one column.
    await wait("document.querySelectorAll('[data-diagram-place=overview] .explanation-diagram-svg-host svg').length===2", 'overview diagrams render');
    // A new explanation shows its diagrams open, every stack.
    assert.deepEqual(await js("[...document.querySelectorAll('.explanation-diagrams[data-collapsed]')].length"), 0, 'no stack starts folded');
    assert.deepEqual(
      await js("[...document.querySelectorAll('[data-diagram-place=overview] .explanation-diagram-card')].map(c=>c.dataset.kind)"),
      ['architecture', 'sequence']
    );
    // Role marks that are not colour: a "new" marker on added nodes, a struck label on removed ones, dashed external.
    const overview = "document.querySelector('[data-diagram-place=overview] [data-diagram-id=overview-arch] .explanation-diagram-svg-host svg')";
    assert.equal(await js(`!!${overview}.querySelector('g.node.added .dg-new')`), true, 'added nodes say "new"');
    assert.equal(
      await js(`getComputedStyle(${overview}.querySelector('g.node.removed .nodeLabel')).textDecorationLine`),
      'line-through'
    );
    assert.match(await js<string>(`${overview}.querySelector('g.node.external :is(path,rect,polygon)')?.getAttribute('style') ?? ''`), /dasharray/);
    assert.equal(await js(`!!${overview}.querySelector('code.dg-ident')`), true, 'identifiers use the code font');
    // The sequence band says what it marks.
    assert.match(await js<string>("document.querySelector('[data-diagram-id=overview-seq] .explanation-diagram-svg-host svg').textContent"), /new/);
    await capture('overview');

    // A section: the stack is at the top of its code column, above the first file, architecture first.
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await wait(`${section(1)}.querySelectorAll('.review-code .explanation-diagram-svg-host svg').length===4`, 'section diagrams render');
    assert.deepEqual(
      await js(`[...${section(1)}.querySelectorAll('.review-code .explanation-diagram-card')].map(c=>c.dataset.diagramId)`),
      ['t1-arch', 't1-class', 't1-state', 't1-seq'],
      'architecture first, then class, state and sequence'
    );
    assert.equal(
      await js(
        `(()=>{const s=${section(1)}.querySelector('.review-code .explanation-diagrams'),f=${section(1)}.querySelector('.review-code .review-file-group');return !!(s.compareDocumentPosition(f)&Node.DOCUMENT_POSITION_FOLLOWING)})()`
      ),
      true,
      'diagrams come before the code'
    );
    assert.equal(await js(`!!${section(1)}.querySelector('.review-narrative .explanation-diagrams')`), false);
    // The text version: components and connections.
    assert.match(
      await js<string>(`${section(1)}.querySelector('[data-diagram-id=t1-arch] .explanation-diagram-text pre').textContent`),
      /Components:[\s\S]*slot\.release \(added\)[\s\S]*Connections:/
    );
    await capture('section');

    // Hover lights a node's edges. Nodes become buttons once the drawing is wired.
    await wait(`!!${section(1)}.querySelector('.dg-linked[data-node=R]')`, 'linked nodes');
    await js(`${section(1)}.querySelector('.dg-linked[data-node=R]').dispatchEvent(new PointerEvent('pointerenter'))`);
    await wait(`${section(1)}.querySelectorAll('[data-diagram-id=t1-arch] path.dg-hot').length===2`, 'edges of the hovered node');
    await js(`${section(1)}.querySelector('.dg-linked[data-node=R]').dispatchEvent(new PointerEvent('pointerleave'))`);
    await wait(`${section(1)}.querySelectorAll('[data-diagram-id=t1-arch] path.dg-hot').length===0`);

    // Click-to-code, by keyboard: a linked node is a button that scrolls the section's code to its line.
    assert.equal(await js(`${section(1)}.querySelector('.dg-linked[data-node=R]').getAttribute('tabindex')`), '0');
    assert.match(await js<string>(`${section(1)}.querySelector('.dg-linked[data-node=R]').getAttribute('aria-label')`), /line 7/);
    await js(
      `(()=>{const n=${section(1)}.querySelector('.dg-linked[data-node=R]');n.focus();n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})()`
    );
    await wait(
      `[...${section(1)}.querySelectorAll('diffs-container')].some(el=>!!el.shadowRoot?.querySelector('[data-here]'))`,
      'the linked line is marked in the code'
    );

    // A state diagram of a lifecycle: its states as nodes, the new and changed states named so as well as tinted, a
    // linked state as a button, and a text version with the transitions and their triggers.
    const states = `${section(1)}.querySelector('[data-diagram-id=t1-state]')`;
    assert.equal(await js(`${states}.dataset.kind`), 'state');
    assert.match(await js<string>(`${states}.querySelector('.explanation-diagram-kind').textContent`), /States/);
    assert.ok((await js<number>(`${states}.querySelectorAll('.explanation-diagram-svg-host svg g.node').length`)) >= 4, 'each state is a node');
    const stateText = await js<string>(`${states}.querySelector('.explanation-diagram-svg-host svg').textContent`);
    // The aliased new state keeps its alias and gains the word once: one box, not a second titled one.
    assert.equal(stateText.split('waiting_for_slot').length - 1, 1, 'the aliased state is drawn once');
    assert.match(stateText, /waiting_for_slot \(new\)/);
    assert.match(stateText, /Held \(changed\)/);
    assert.match(stateText, /\[new\]/, 'a new transition says so');
    await waitNodes(states, `!!${states}.querySelector('.dg-linked[data-node=Held]')`, 'a linked state is a button');
    assert.match(await js<string>(`${states}.querySelector('.dg-linked[data-node=Held]').getAttribute('aria-label')`), /line 2/);
    const stateAlt = await js<string>(`${states}.querySelector('.explanation-diagram-text pre').textContent`);
    for (const part of ['Held (changed)', 'waiting_for_slot (new)', 'Free', 'acquire()'])
      assert.ok(stateAlt.includes(part), `the text version names ${part}`);
    await js(`${states}.scrollIntoView({block:'center'})`);
    await capture('state');
    // A class diagram of the types: an added type carries «new», an interface its annotation, and the text version
    // lists the relations.
    const types = `${section(1)}.querySelector('[data-diagram-id=t1-class]')`;
    assert.equal(await js(`${types}.dataset.kind`), 'class');
    assert.match(await js<string>(`${types}.querySelector('.explanation-diagram-kind').textContent`), /Types/);
    assert.ok((await js<number>(`${types}.querySelectorAll('.explanation-diagram-svg-host svg g.node').length`)) >= 5, 'each type is a node');
    const typeText = await js<string>(`${types}.querySelector('.explanation-diagram-svg-host svg').textContent`);
    assert.match(typeText, /interface/);
    assert.match(typeText, /new/);
    assert.match(typeText, /\[removed\]/, 'a removed member says so');
    await waitNodes(types, `!!${types}.querySelector('.dg-linked[data-node=CommandQueue]')`, 'a linked type is a button');
    const typeAlt = await js<string>(`${types}.querySelector('.explanation-diagram-text pre').textContent`);
    for (const part of ['AdaptiveScheduler', 'implements', 'BatchScheduler', 'CommandQueue', 'Slot', '(removed)'])
      assert.ok(typeAlt.includes(part), `the text version names ${part}`);
    await js(`${types}.scrollIntoView({block:'center'})`);
    await capture('class');

    // A diagram being drawn holds its place; a failed one leaves no slot; a planned one offers Draw.
    await js(`window.selectOption('[aria-label="Explanation section"]', '2')`);
    await wait(`!!${section(2)}.querySelector('.explanation-diagram-placeholder[data-diagram-id=t2-seq]')`);
    assert.match(await js<string>(`${section(2)}.querySelector('.explanation-diagram-placeholder').textContent`), /Drawing sequence diagram/);
    assert.equal(await js(`!!${section(2)}.querySelector('[data-diagram-id=t2-failed]')`), false, 'no slot for a failed diagram');
    // A chain too wide for the code column is drawn top to bottom inline, with labels at a readable size
    // (lib/diagram-direction.ts READABLE_LABEL_PX); the expanded view keeps the author's left to right.
    const wide = `${section(2)}.querySelector('[data-diagram-id=t2-wide]')`;
    await wait(`${wide}?.querySelector('.explanation-diagram-mermaid')?.dataset.direction==='TB'`, 'the wide chain is drawn top to bottom');
    const inline = await js<{ width: number; height: number; label: number }>(
      `(()=>{const svg=${wide}.querySelector('.explanation-diagram-svg-host svg'),[,,w,h]=svg.getAttribute('viewBox').split(/[\\s,]+/).map(Number),label=svg.querySelector('.nodeLabel');return {width:w,height:h,label:parseFloat(getComputedStyle(label).fontSize)*svg.getBoundingClientRect().width/w}})()`
    );
    assert.ok(inline.height > inline.width, `inline it runs top to bottom (${inline.width}×${inline.height})`);
    assert.ok(inline.label >= 11, `inline labels read at ${inline.label.toFixed(1)}px`);
    await js(`${wide}.querySelector('[aria-label="Expand Every hop a command takes"]').click()`);
    await wait("!!document.querySelector('.mermaid-dialog .mermaid-zoom-art svg')", 'the expanded view');
    const expanded = await js<number[]>("document.querySelector('.mermaid-dialog .mermaid-zoom-art svg').getAttribute('viewBox').split(/[\\s,]+/).map(Number)");
    assert.ok(expanded[2] > expanded[3] * 2, `expanded it stays left to right (${expanded[2]}×${expanded[3]})`);
    await capture('wide-expanded');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait("!document.querySelector('.mermaid-dialog')", 'the expanded view closes');
    // A decision diagram of a guard chain: a themed flowchart after the architecture map, its checks as diamonds, and a
    // text version that lists the checks in order with their outcomes.
    const decision = `${section(2)}.querySelector('[data-diagram-id=t2-decision]')`;
    await wait(`!!${decision}?.querySelector('.explanation-diagram-svg-host svg')`, 'the decision diagram renders');
    assert.equal(await js(`${decision}.dataset.kind`), 'decision');
    assert.match(await js<string>(`${decision}.querySelector('.explanation-diagram-kind').textContent`), /Decision/);
    assert.deepEqual(
      await js(`[...${section(2)}.querySelectorAll('.review-code .explanation-diagram-card:not(.explanation-diagram-placeholder)')].map(c=>c.dataset.diagramId).filter(id=>id==='t2-wide'||id==='t2-decision')`),
      ['t2-wide', 't2-decision'],
      'architecture first, then decision'
    );
    assert.ok((await js<number>(`${decision}.querySelectorAll('.explanation-diagram-svg-host svg g.node polygon').length`)) >= 3, 'each check is a diamond');
    assert.equal(await js(`!!${decision}.querySelector('.explanation-diagram-svg-host svg g.node.added .dg-new')`), true, 'the added check says "new"');
    assert.equal(await js(`${decision}.querySelector('.explanation-diagram-mermaid')?.dataset.rendered`), 'light', 'drawn for the light theme');
    // The text version lists the checks in order, with their outcomes.
    const outline = await js<string>(`${decision}.querySelector('.explanation-diagram-text pre').textContent`);
    const at = ['queue.closed set?', 'command.size over maxBytes?', 'pending at capacity?'].map((check) => outline.indexOf(check));
    assert.ok(at.every((index, i) => index >= 0 && (i === 0 || index > at[i - 1])), `the checks in order: ${outline}`);
    for (const outcome of ['Err QueueClosed', 'Err TooLarge', 'wait for a slot', 'push and wake worker']) assert.ok(outline.includes(outcome), outcome);
    await js(`${decision}.scrollIntoView({block:'center'})`);
    await capture('decision');
    // Draw: a placeholder while it draws, then the saved diagram in place (main's `diagramsAt` reloads the explanation;
    // the fixture's Draw saves it the same way). The fixture's answer is held until the placeholder is checked.
    await js(
      "window.drawCalls=[];window.fixtureDraw=window.electronAPI.drawExplanationDiagram;window.electronAPI.drawExplanationDiagram=(...args)=>{window.drawCalls.push(args);return new Promise(resolve=>{window.finishDraw=()=>resolve(window.fixtureDraw(...args))})};0"
    );
    await js(`${section(2)}.querySelector('[aria-label="Draw Batch size against latency"]').click()`);
    await wait(`!!${section(2)}.querySelector('.explanation-diagram-placeholder[data-diagram-id=t2-ill]')`, 'Draw shows a placeholder');
    assert.deepEqual(await js('window.drawCalls'), [['workbench-review', 'slide-2', 't2-ill']]);
    await capture('drawing');
    await js('window.finishDraw()');
    await wait(
      `!!${section(2)}.querySelector('.explanation-diagram-card[data-diagram-id=t2-ill]:not(.explanation-diagram-placeholder) .svg-illustration iframe')`,
      'a successful Draw shows its diagram'
    );
    assert.equal(await js(`!!${section(2)}.querySelector('.explanation-diagram-offer[data-diagram-id=t2-ill]')`), false);
    await js('window.electronAPI.drawExplanationDiagram=window.fixtureDraw;0');
    // A Draw that ends dropped leaves no slot, and says so.
    await js(`window.selectOption('[aria-label="Explanation section"]', '3')`);
    await wait(`!!${section(3)}.querySelector('[aria-label="Draw Who cancels a batch"]')`);
    await js(`${section(3)}.querySelector('[aria-label="Draw Who cancels a batch"]').click()`);
    await wait(`!${section(3)}.querySelector('[data-diagram-id=t3-arch]')`, 'a dropped draw leaves no slot');
    assert.match(await js<string>(`${section(3)}.querySelector('.explanation-diagrams-notice').textContent`), /was not drawn/);

    // An older explanation's saved illustration shows in the new slot, above the code.
    await js(`window.selectOption('[aria-label="Explanation section"]', '3')`);
    await wait(`!!${section(3)}.querySelector('.review-code .explanation-diagrams .svg-illustration iframe')`, 'the saved illustration');
    assert.equal(await js(`${section(3)}.querySelector('.explanation-diagram-card:has(.svg-illustration)').dataset.kind`), 'illustration');

    // The theme switch renders every Mermaid diagram again with the dark tokens.
    const before = await js<string>("document.querySelector('[data-diagram-id=overview-arch] .explanation-diagram-svg-host svg').outerHTML");
    await wait("[...document.querySelectorAll('.explanation-diagram-mermaid')].every(e=>e.dataset.rendered==='light')");
    await js("document.documentElement.classList.add('dark')");
    await wait("[...document.querySelectorAll('.explanation-diagram-mermaid')].every(e=>e.dataset.rendered==='dark')", 'dark re-render');
    assert.notEqual(await js<string>("document.querySelector('[data-diagram-id=overview-arch] .explanation-diagram-svg-host svg').outerHTML"), before);
    assert.match(await js<string>("document.querySelector('[data-diagram-id=overview-arch] .explanation-diagram-svg-host svg').outerHTML"), /#9bb8ff/i, 'the dark ring token');
    assert.equal(
      await js("document.querySelector('[data-diagram-id=t2-decision] .explanation-diagram-mermaid')?.dataset.rendered"),
      'dark',
      'the decision diagram follows the dark theme'
    );
    await js("document.querySelector('[data-diagram-id=t2-decision]').scrollIntoView({block:'center'})");
    await capture('decision-dark');
    await js(`window.selectOption('[aria-label="Explanation section"]', '1')`);
    await capture('dark');
    for (const id of ['t1-state', 't1-class'])
      assert.equal(await js(`document.querySelector('[data-diagram-id=${id}] .explanation-diagram-mermaid').dataset.rendered`), 'dark', `${id} follows the dark theme`);
    await js("document.querySelector('[data-diagram-id=t1-state]').scrollIntoView({block:'center'})");
    await capture('state-dark');
    await js("document.querySelector('[data-diagram-id=t1-class]').scrollIntoView({block:'center'})");
    await capture('class-dark');
    await js("document.documentElement.classList.remove('dark')");
    await wait("[...document.querySelectorAll('.explanation-diagram-mermaid')].every(e=>e.dataset.rendered==='light')");

    // Hiding one place's diagrams folds only that place, to a "Show N diagrams" button with the titles beside it.
    const stack = (n: number) => `${section(n)}.querySelector('.explanation-diagrams')`;
    const show = `${stack(1)}?.querySelector('.explanation-diagrams-show')`;
    await js(`${stack(1)}.querySelector('.explanation-diagrams-toggle').click()`);
    await wait(`${stack(1)}.hasAttribute('data-collapsed')&&document.activeElement===${show}`, 'section 1 folds, and focus moves to Show');
    assert.equal(await js(`${stack(2)}.hasAttribute('data-collapsed')`), false, "another section's diagrams stay open");
    assert.equal(await js("document.querySelector('[data-diagram-place=overview]').hasAttribute('data-collapsed')"), false, 'the overview stays open');
    assert.equal(await js(`${stack(1)}.querySelectorAll('.explanation-diagram-card').length`), 0, 'the folded stack shows no diagrams');
    assert.match(await js<string>(`${show}.textContent`), /^Show \d+ diagrams?( · \d+ to draw)?$/, 'the button counts the drawn diagrams');
    assert.equal(await js(`${show}.getAttribute('aria-expanded')`), 'false');
    assert.ok((await js<string>(`${stack(1)}.querySelector('.explanation-diagrams-titles').textContent`)).length > 0, 'the titles sit beside it');
    assert.equal(await js("localStorage.getItem('gnosis-explanation-diagrams-collapsed')"), null, 'the fold is not stored');
    await capture('collapsed');
    // Show brings them back, with focus on the stack's Hide toggle.
    await js(`${show}.click()`);
    await wait(
      `!${stack(1)}.hasAttribute('data-collapsed')&&${stack(1)}.querySelectorAll('.explanation-diagram-card').length>0&&document.activeElement===${stack(1)}.querySelector('.explanation-diagrams-toggle')`,
      'Show opens the diagrams'
    );
    assert.equal(await js(`${stack(1)}.querySelector('.explanation-diagrams-toggle').getAttribute('aria-expanded')`), 'true');

    // A restart (a fresh page on the same storage) opens every diagram: a fold from this session, or one an older
    // version kept for every stack, is not carried over.
    await js(`${stack(1)}.querySelector('.explanation-diagrams-toggle').click()`);
    await wait(`${stack(1)}.hasAttribute('data-collapsed')`, 'section 1 folds again');
    await js("localStorage.setItem('gnosis-explanation-diagrams-collapsed','1')");
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?explanation-diagrams&theme=light`);
    await openExplanation();
    await wait(
      `!!${stack(1)}&&!!document.querySelector('[data-diagram-place=overview]')&&!document.querySelector('.explanation-diagrams[data-collapsed]')&&${stack(1)}.querySelectorAll('.explanation-diagram-card').length>0`,
      'diagrams open after a restart'
    );
    assert.equal(await js("localStorage.getItem('gnosis-explanation-diagrams-collapsed')"), null, 'the old app-wide fold is dropped');

    // The Diagrams setting: Automatic by default, On request and Off as choices.
    await loadWorkbenchPage(win, (process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-options.html'), {
      ready: "document.querySelector('.explanation-setup-dialog')",
    });
    const setting = "document.querySelector('.explanation-diagrams-setting')";
    await wait(`!!${setting}`);
    assert.equal(await js(`${setting}.querySelector('[aria-checked=true]').textContent`), 'Automatic');
    await js(`[...${setting}.querySelectorAll('[role=radio]')].find(b=>b.textContent==='On request').click()`);
    await wait(`${setting}.querySelector('[aria-checked=true]').textContent==='On request'`, 'On request is chosen');
    assert.match(await js<string>(`${setting}.querySelector('.explanation-diagrams-description').textContent`), /Draw/);
    await capture('setting');
    console.log('explanation-diagrams: all checks passed');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

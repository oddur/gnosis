import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, setViewport, settleStill, waitFor, waitForWorkbenchQueue, waitSettled } from './workbench-ready';

/**
 * The schema diff for Postgres migrations (components/SchemaDiffCards.tsx), on the workbench fixture's `?schema-diff`
 * scenario (tests/fixtures/schema-diff.ts): in Changes, the Diff | Schema switch, the risk notes and cards, a row that
 * opens its statement in the diff, and the quiet line for a migration no reader can read; in the Explanation, the same cards in the
 * section's diagram stack above the code. Screenshots, when asked for, in light and dark at 1440 and 1024.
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
    "({tab:document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent,files:[...document.querySelectorAll('section[aria-label$=\".sql\"]')].map(s=>s.getAttribute('aria-label')),switches:[...document.querySelectorAll('.schema-view-switch')].map(s=>s.closest('section')?.getAttribute('aria-label')+':'+[...s.querySelectorAll('button')].map(b=>b.textContent+'='+b.getAttribute('aria-pressed')).join(',')),cards:document.querySelectorAll('.schema-table').length,status:[...document.querySelectorAll('.markdown-preview-status')].map(e=>e.textContent),stacks:[...document.querySelectorAll('.explanation-diagram-card')].map(c=>c.dataset.diagramId)})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  /**
   * Presses a visible button by its text, as a pointer does: mousedown, then click. A Radix tab (the PR's Changes tab)
   * switches on mousedown, so `click()` alone leaves the page on Conversation.
   */
  const press = (label: string) =>
    js(
      `(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.checkVisibility({visibilityProperty:true})&&b.textContent.trim()===${JSON.stringify(label)});if(!e)throw Error('Missing button '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/schema/build');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const migration = 'services/wallet/migrations/Ledger/2026-10-05-00001-SealRanges.sql';
  // A SQL Server migration with no reader: one quiet line over its diff.
  const unsupported = 'services/billing/migrations/V12__add_invoice_due.sql';
  const file = (p: string) => `document.querySelector('section[aria-label=${JSON.stringify(p)}]')`;
  const pressed = (label: string) =>
    `[...(${file(migration)}?.querySelectorAll('.schema-view-switch button')??[])].find(b=>b.textContent==='${label}')?.getAttribute('aria-pressed')==='true'`;
  const clickMode = (label: string) =>
    js(`[...${file(migration)}.querySelectorAll('.schema-view-switch button')].find(b=>b.textContent==='${label}').click()`);
  /** Light and dark at both widths: the theme is the class the app sets. */
  const captureAll = async (name: string, ready: string, subject?: string) => {
    for (const [width, height] of [[1440, 900], [1024, 800]] as const) {
      await setViewport(win, width, height);
      // A resize can move the subject out of the rendered range; bring it back first.
      if (subject) await js(`${subject}?.scrollIntoView({block:'start'})`);
      for (const theme of ['light', 'dark'] as const) {
        await js(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
        await wait(ready, `${name} at ${width} in ${theme}`);
        await capture(`${name}-${theme}-${width}`);
      }
    }
    await js("document.documentElement.classList.remove('dark')");
    await setViewport(win, 1440, 900);
  };
  try {
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?schema-diff&keep-progress&theme=light`);
    await js("document.title='Gnosis — schema diff checks'; localStorage.removeItem('gnosis-schema-view:v1')");
    await waitForWorkbenchQueue(win.webContents);

    // ── Changes ──
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR')", 'Open PR');
    await press('Open PR');
    await wait("!!document.querySelector('.pr-description')", 'the PR page');
    await press('Changes');
    // The PR's own tabs: the workspace tabs above them are role=tab too, and one of those is always selected.
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent==='Changes'", 'the Changes tab');
    // Changes renders only the files near the viewport, and the macOS and Windows runners have a shorter work area than
    // the 1440×900 asked for, so a file further down may not be in the page yet. Open each migration from the file tree,
    // as a reviewer would, so it is rendered on any window. The tree lives in a shadow root.
    await js(
      'window.deepAll=(selector,root=document)=>[...root.querySelectorAll(selector),...[...root.querySelectorAll(\'*\')].filter(e=>e.shadowRoot).flatMap(e=>window.deepAll(selector,e.shadowRoot))];0'
    );
    const openFile = async (p: string) => {
      const name = JSON.stringify(p.split('/').pop() ?? p);
      await wait(`window.deepAll('[role=treeitem]').some(e=>e.getAttribute('aria-label')===${name})`, `the tree row for ${p}`);
      await js(`window.deepAll('[role=treeitem]').find(e=>e.getAttribute('aria-label')===${name}).click()`);
      await wait(`!!${file(p)}`, `the section for ${p}`);
    };
    await openFile(migration);
    // Schema is the default for a migration: the cards replace the diff, risk notes on top.
    await wait(`!!${file(migration)}?.querySelector('.schema-diff .schema-table')`, 'the schema cards');
    assert.equal(await js(pressed('Schema')), true, 'Schema is the default');
    assert.equal(await js(`!!${file(migration)}.querySelector('.changes-code')`), false, 'the cards stand in for the diff');
    assert.equal(
      await js(`${file(migration)}.querySelector('.schema-diff').firstElementChild.className`),
      'schema-risks',
      'risk notes come first'
    );
    assert.ok((await js<number>(`${file(migration)}.querySelectorAll('.schema-risk[data-severity=warning]').length`)) > 0);
    // FK edges are drawn once the cards are laid out.
    await wait(`${file(migration)}.querySelectorAll('.schema-edges path').length>0`, 'foreign key edges');
    await js(`${file(migration)}.scrollIntoView({block:'start'})`);
    await captureAll('changes-schema', `!!${file(migration)}?.querySelector('.schema-edges path')`, file(migration));

    // The raw diff is one click away, and back.
    await clickMode('Diff');
    await wait(`!!${file(migration)}.querySelector('.changes-code')`, 'the diff');
    assert.equal(await js(pressed('Diff')), true);
    await clickMode('Schema');
    await wait(`!!${file(migration)}.querySelector('.schema-diff') && !${file(migration)}.querySelector('.changes-code')`, 'the cards again');

    // A row opens its statement: the diff shows, and the jump lands on the line.
    const line = await js<number>(
      `(()=>{const b=${file(migration)}.querySelector('.schema-row[data-change=removed] button.schema-row-button');const n=Number(b.getAttribute('aria-label').match(/line (\\d+)/)[1]);b.click();return n})()`
    );
    assert.ok(line > 0);
    await wait(`!!${file(migration)}.querySelector('.changes-code')`, 'the diff after a row click');
    await waitSettled(win.webContents, 'changes-jump');
    assert.equal(await js(pressed('Diff')), true, 'the jump shows the diff');

    // A SQL Server migration with no model keeps its diff, under one quiet line, and offers no Schema mode.
    await openFile(unsupported);
    await js(`${file(unsupported)}.scrollIntoView({block:'start'})`);
    await wait(`!!${file(unsupported)}?.querySelector('.schema-unsupported-status')`, 'the quiet line');
    assert.equal(await js(`!!${file(unsupported)}.querySelector('.schema-view-switch')`), false);
    assert.equal(await js(`${file(unsupported)}.querySelectorAll('.schema-risk,.schema-table').length`), 0);

    // ── Explanation ──
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?schema-diff&theme=light`);
    await waitForWorkbenchQueue(win.webContents);
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open AI explanation')", 'Open AI explanation');
    await press('Open AI explanation');
    await wait("!!document.querySelector('.explanation-reader')", 'the reader');
    const card = "document.querySelector('[data-explanation-section=\"1\"] [data-diagram-id=schema]')";
    await wait(`!!${card}?.querySelector('.schema-table')`, 'the schema card');
    // Above the code, first in the section's diagram stack, and the same cards as Changes.
    assert.equal(
      await js(`${card}.closest('.explanation-diagrams-list').firstElementChild===${card}`),
      true,
      'the schema card leads the stack'
    );
    assert.equal(
      await js(`(()=>{const stack=${card}.closest('.explanation-diagrams');const code=stack.parentElement.querySelector('diffs-container,.review-diff');return !code||!!(stack.compareDocumentPosition(code)&Node.DOCUMENT_POSITION_FOLLOWING)})()`),
      true,
      'the stack sits above the code'
    );
    assert.ok((await js<number>(`${card}.querySelectorAll('.schema-risk').length`)) > 0, 'the same risk notes');
    await wait(`${card}.querySelectorAll('.schema-edges path').length>0`, 'edges in the explanation');
    await js(`${card}.scrollIntoView({block:'start'})`);
    await captureAll('explanation-schema', `!!${card}?.querySelector('.schema-edges path')`, card);
    console.log('Schema diff checks passed.');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});

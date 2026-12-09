import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { captureStill, loadWorkbenchPage, screenshotsEnabled, settleStill, waitFor, waitForWorkbenchQueue } from './workbench-ready';
import type { ExplanationSnapshot } from '../lib/explanation-snapshot';

/**
 * The dependency and call-graph diff (components/DependencyGraphCard.tsx), on the workbench fixture's
 * `?dependency-graph` scenario (tests/fixtures/dependency-graph.ts): Changes' Dependencies view draws the module graph
 * with its legend, switches to the call graph, and a node opens its file; the Explanation's overview shows the same
 * graph, marked as built from the code; and an export carries it drawn in light and dark.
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
    "({tab:document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent,error:document.querySelector('details pre')?.textContent,tabs:[...document.querySelectorAll('.pr-overview-tabs [role=tab]')].map(t=>t.textContent+'='+t.dataset.state),buttons:[...document.querySelectorAll('.changes-toolbar button')].map(b=>b.getAttribute('aria-label')||b.textContent.trim()),dialog:!!document.querySelector('.dependency-graph-dialog'),status:[...document.querySelectorAll('.dependency-graph-status')].map(e=>e.textContent),cards:[...document.querySelectorAll('.explanation-diagram-card')].map(c=>c.dataset.diagramId+':'+(c.querySelector('.explanation-diagram-mermaid')?.dataset.rendered??'-')),sections:[...document.querySelectorAll('section[aria-label^=\"src/\"]')].map(s=>s.getAttribute('aria-label'))})";
  const wait = (expression: string, label?: string) => waitFor(win.webContents, expression, { label, dump });
  /** Presses a visible button by its text, as a pointer does: a Radix tab switches on mousedown. */
  const press = (label: string, within = 'document') =>
    js(
      `(()=>{const e=[...${within}.querySelectorAll('button')].find(b=>b.checkVisibility({visibilityProperty:true})&&b.textContent.trim()===${JSON.stringify(label)});if(!e)throw Error('Missing button '+${JSON.stringify(label)});e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));e.click()})()`
    );
  const shots = process.env.GNOSIS_SCREENSHOT_DIR ?? path.resolve('.impeccable/dependencies/build');
  const capture = async (name: string) => {
    if (!screenshotsEnabled()) return settleStill(win);
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), (await captureStill(win)).toPNG());
  };
  const card = (id: string, within = 'document') => `${within}.querySelector('[data-diagram-id=${id}]')`;
  const drawn = (id: string, within = 'document') => `!!${card(id, within)}?.querySelector('.explanation-diagram-mermaid[data-rendered] svg')`;
  try {
    // ── Changes: the Dependencies view ──
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?dependency-graph&keep-progress&theme=light`);
    await js("document.title='Gnosis — dependency graph checks'; localStorage.removeItem('gnosis-explanation-diagrams-collapsed')");
    await waitForWorkbenchQueue(win.webContents);
    await js("[...document.querySelectorAll('.queue-row-main')].find(b=>b.textContent.includes('Fix reconnect')).click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open PR')", 'Open PR');
    await press('Open PR');
    await wait("!!document.querySelector('.pr-description')", 'the PR page');
    await press('Changes');
    await wait("document.querySelector('.pr-overview-tabs [role=tab][data-state=active]')?.textContent==='Changes'", 'the Changes tab');
    const graphButton = "document.querySelector('.changes-toolbar button[aria-label=Dependencies]')";
    await wait(`!!${graphButton}`, 'the Dependencies button');
    await js(`${graphButton}.click()`);
    const dialog = "document.querySelector('.dependency-graph-dialog')";
    await wait(drawn('dependencies-modules', dialog), 'the module graph in the dialog');
    // Built from the code, with its legend, the new cycle named, and new and removed edges marked by more than colour.
    assert.equal(await js(`${card('dependencies-modules', dialog)}.querySelector('.explanation-diagram-kind').textContent`), 'Built from the code');
    assert.ok((await js<number>(`${dialog}.querySelectorAll('.dependency-legend li').length`)) >= 3, 'the legend');
    assert.match(await js<string>(`${card('dependencies-modules', dialog)}.querySelector('.explanation-diagram-takeaway').textContent`), /cycle/);
    const labels = await js<string[]>(`[...${card('dependencies-modules', dialog)}.querySelectorAll('.edgeLabel')].map(e=>e.textContent.trim()).filter(Boolean)`);
    assert.ok(labels.some((label) => label.startsWith('new')), `a new edge: ${labels.join(', ')}`);
    assert.ok(labels.includes('removed'), `a removed edge: ${labels.join(', ')}`);
    await capture('changes-dependencies-modules');

    // The call graph, a switch away, shows the moved function where it went.
    await press('Calls', dialog);
    await wait(drawn('dependencies-calls', dialog), 'the call graph');
    assert.match(await js<string>(`${card('dependencies-calls', dialog)}.querySelector('.explanation-diagram-mermaid svg').textContent`), /moved from worker\.ts/);
    await capture('changes-dependencies-calls');

    // A node of a changed file opens it in Changes.
    await press('Modules', dialog);
    await wait(drawn('dependencies-modules', dialog), 'the module graph again');
    await js(`[...${dialog}.querySelectorAll('g.node.dg-linked')].find(e=>e.getAttribute('aria-label').startsWith('batch.ts')).dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`!${dialog}`, 'the dialog to close');
    await wait("!!document.querySelector('section[aria-label=\"deps/batch.ts\"]')", 'the file the node opened');

    // ── Explanation: the overview's graph ──
    await loadWorkbenchPage(win, `${process.env.GNOSIS_WORKBENCH_URL}?dependency-graph&theme=light`);
    await waitForWorkbenchQueue(win.webContents);
    await js("document.querySelector('.queue-item:has(.queue-disclosure) .queue-row-main').click()");
    await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Open AI explanation')", 'Open AI explanation');
    await press('Open AI explanation');
    await wait("!!document.querySelector('.explanation-reader')", 'the reader');
    const overview = "document.querySelector('.explanation-introduction')";
    await wait(drawn('dependencies-modules', overview), 'the overview graph');
    assert.equal(await js(`${card('dependencies-modules', overview)}.querySelector('.explanation-diagram-kind').textContent`), 'Built from the code');
    await js(`${card('dependencies-modules', overview)}.scrollIntoView({block:'start'})`);
    await capture('explanation-dependencies');
    for (const theme of ['dark', 'light'] as const) {
      await js(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
      await wait(`${card('dependencies-modules', overview)}?.querySelector('.explanation-diagram-mermaid')?.dataset.rendered==='${theme}'`, `the overview graph in ${theme}`);
      await capture(`explanation-dependencies-${theme}`);
    }

    // ── Export: the overview graph, drawn in both themes ──
    await loadWorkbenchPage(win, `${(process.env.GNOSIS_WORKBENCH_URL ?? '').replace('workbench.html', 'explanation-export.html')}?code=diffs&fixture=dependencies`, {
      ready: 'document.documentElement.dataset.snapshotBuilt !== undefined',
    });
    assert.equal(await js('window.__snapshotError ?? ""'), '', 'the snapshot builds');
    const snapshot = JSON.parse(await js<string>('window.__snapshotJson')) as ExplanationSnapshot;
    const exported = snapshot.overview?.diagrams.filter((diagram) => diagram.computed) ?? [];
    assert.deepEqual(exported.map((diagram) => diagram.id), ['dependencies-modules', 'dependencies-calls']);
    for (const diagram of exported) {
      assert.match(diagram.mermaid?.svg.light ?? '', /<svg/);
      assert.match(diagram.mermaid?.svg.dark ?? '', /<svg/);
      assert.notEqual(diagram.mermaid?.svg.light, diagram.mermaid?.svg.dark, 'each theme is drawn');
    }
    console.log('Dependency graph checks passed.');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
